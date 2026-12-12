import { createPrivateKey, X509Certificate } from 'crypto'
import fs from 'fs'
import path from 'path'
import { generate } from 'selfsigned'
import { isValidLanHostname } from '../shared/lanAuth'

export interface LanCertificate {
  keyPath: string
  certPath: string
  caCertPath: string
  fingerprint: string
}

/** DNS entries of the certificate's subjectAltName, lower-cased. */
function certificateDnsNames(certificate: X509Certificate): string[] {
  return String(certificate.subjectAltName || '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.startsWith('dns:'))
    .map((entry) => entry.slice(4).trim())
}

/**
 * Ensure a local CA and a leaf certificate bound to `address` (an IPv4 LAN
 * address) exist under `securityDir`, regenerating them when missing, expired
 * (24h margin), mismatched with the address, or no longer matching each other.
 * When a valid `hostname` is given, the leaf certificate also carries the
 * hostname as a DNS SAN (so https://<hostname> validates) and any hostname
 * change triggers regeneration.
 *
 * Shared by the Electron main process (`<userData>/lan-security`) and the
 * standalone Express server (`<FLAXEO_DATA_PATH>/lan-security`). File modes:
 * private key 0o600, certificates 0o644 (POSIX; Windows uses ACLs).
 */
export async function ensureLanCertificate(
  address: string,
  securityDir: string,
  hostname?: string
): Promise<LanCertificate> {
  const dnsHostname = isValidLanHostname(hostname) ? hostname.toLowerCase() : undefined
  const suffix = address.replace(/[^a-zA-Z0-9.-]/g, '_')
  const caKeyPath = path.join(securityDir, 'flaxeo-local-ca.key.pem')
  const caCertPath = path.join(securityDir, 'flaxeo-local-ca.cert.pem')
  const keyPath = path.join(securityDir, `lan-v2-${suffix}.key.pem`)
  const certPath = path.join(securityDir, `lan-v2-${suffix}.cert.pem`)
  fs.mkdirSync(securityDir, { recursive: true, mode: 0o700 })

  let regenerateAuthority = !fs.existsSync(caKeyPath) || !fs.existsSync(caCertPath)
  if (!regenerateAuthority) {
    try {
      const authority = new X509Certificate(fs.readFileSync(caCertPath))
      regenerateAuthority =
        !authority.ca ||
        Date.parse(authority.validTo) <= Date.now() + 24 * 60 * 60 * 1000 ||
        !authority.checkPrivateKey(createPrivateKey(fs.readFileSync(caKeyPath)))
    } catch {
      regenerateAuthority = true
    }
  }

  if (regenerateAuthority) {
    const authority = await generate([{ name: 'commonName', value: 'Flaxeo Image Local CA' }], {
      keyType: 'ec',
      curve: 'P-256',
      algorithm: 'sha256',
      notAfterDate: new Date(Date.now() + 10 * 365 * 24 * 60 * 60 * 1000),
      extensions: [
        { name: 'basicConstraints', cA: true, critical: true },
        { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true }
      ]
    })
    fs.writeFileSync(caKeyPath, authority.private, { mode: 0o600 })
    fs.writeFileSync(caCertPath, authority.cert, { mode: 0o644 })
  }

  let regenerate = regenerateAuthority || !fs.existsSync(keyPath) || !fs.existsSync(certPath)
  if (!regenerate) {
    try {
      const certificate = new X509Certificate(fs.readFileSync(certPath))
      const authority = new X509Certificate(fs.readFileSync(caCertPath))
      const dnsNames = certificateDnsNames(certificate)
      regenerate =
        Date.parse(certificate.validTo) <= Date.now() + 24 * 60 * 60 * 1000 ||
        certificate.checkIP(address) !== address ||
        // Exactly one DNS SAN matching the requested hostname, or none at all
        // when no hostname is configured.
        (dnsHostname
          ? dnsNames.length !== 1 || dnsNames[0] !== dnsHostname
          : dnsNames.length !== 0) ||
        !certificate.verify(authority.publicKey) ||
        !certificate.checkPrivateKey(createPrivateKey(fs.readFileSync(keyPath)))
    } catch {
      regenerate = true
    }
  }

  if (regenerate) {
    const generated = await generate([{ name: 'commonName', value: address }], {
      keyType: 'ec',
      curve: 'P-256',
      algorithm: 'sha256',
      notAfterDate: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      ca: {
        key: fs.readFileSync(caKeyPath, 'utf8'),
        cert: fs.readFileSync(caCertPath, 'utf8')
      },
      extensions: [
        { name: 'basicConstraints', cA: false },
        { name: 'keyUsage', digitalSignature: true, keyAgreement: true },
        { name: 'extKeyUsage', serverAuth: true },
        {
          name: 'subjectAltName',
          altNames: [
            { type: 7, ip: address },
            ...(dnsHostname ? [{ type: 2 as const, value: dnsHostname }] : [])
          ]
        }
      ]
    })
    fs.writeFileSync(keyPath, generated.private, { mode: 0o600 })
    fs.writeFileSync(certPath, generated.cert, { mode: 0o644 })
  }

  try {
    fs.chmodSync(keyPath, 0o600)
    fs.chmodSync(caKeyPath, 0o600)
  } catch {
    // Windows ACLs are used instead of POSIX modes.
  }
  const certificate = new X509Certificate(fs.readFileSync(certPath))
  return { keyPath, certPath, caCertPath, fingerprint: certificate.fingerprint256 }
}

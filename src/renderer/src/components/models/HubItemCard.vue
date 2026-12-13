<script setup lang="ts">
/**
 * One search result card of the Models → Browse online grid. Both the compatible
 * results and the "may be incompatible" block below them render the same card;
 * clicking opens the repo's file list in the parent's side panel.
 */
import type { HubItem } from '../../../../shared/modelHub'

defineProps<{ item: HubItem; selected?: boolean }>()
defineEmits<{ open: [] }>()

const count = (n: number): string =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n)
</script>

<template>
  <button
    type="button"
    class="overflow-hidden rounded-xl border text-left transition-colors hover:border-foreground/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
    :class="selected ? 'border-foreground/40' : 'border-border/70'"
    @click="$emit('open')"
  >
    <div class="aspect-[16/9] bg-muted">
      <img
        v-if="item.image"
        :src="item.image"
        :alt="item.name"
        loading="lazy"
        referrerpolicy="no-referrer"
        class="size-full object-cover"
        @error="($event.target as HTMLImageElement).style.display = 'none'"
      />
    </div>
    <div class="p-3">
      <p class="truncate text-sm font-medium" :title="item.name">{{ item.name }}</p>
      <p class="truncate text-xs text-muted-foreground">
        {{ item.type }} · {{ item.author }} · {{ count(item.downloads) }} downloads
      </p>
    </div>
  </button>
</template>

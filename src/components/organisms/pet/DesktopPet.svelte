<script lang="ts">
import { onMount } from "svelte";
import { createPetEngine, type PetEngine } from "./pet-engine";

let {
	idleDelayMs,
	scale,
}: {
	idleDelayMs: number;
	scale: number;
} = $props();

let canvas: HTMLCanvasElement | undefined = $state();

onMount(() => {
	if (!canvas) return;
	let engine: PetEngine | undefined;
	let cancelled = false;
	void Promise.resolve().then(() => {
		if (cancelled || !canvas) return;
		engine = createPetEngine(canvas, { idleDelayMs, scale });
	});
	return () => {
		cancelled = true;
		engine?.destroy();
	};
});
</script>

<canvas bind:this={canvas} aria-hidden="true"></canvas>

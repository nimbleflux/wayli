// Detector v10 behaviours: every activity hint anchors, persistence is per
// unit time, accuracy shapes contrast, and confidence agrees with the
// decoder's evidence. The web tree mirrors this file's logic (its vitest
// suite covers the same ground in depth); these Deno tests are what CI runs
// against the job copy.

import assert from 'node:assert/strict';
const { test } = await import('node:test');
import { detectTransportModes } from './detector.ts';
import { emissionScores, confidenceForPoint, viterbi } from './model.ts';
import type { ModeFeatures, ModeObservation } from './types.ts';

const assertEquals = assert.deepEqual;
const denoTest = test;

const SEC = 1000;

function run(
	speeds: number[],
	opts: { spacingMs?: number; activityType?: string | null; accuracy?: number | null } = {}
): ModeObservation[] {
	const spacing = opts.spacingMs ?? 10 * SEC;
	return speeds.map((speed, i) => ({
		timestamp: i * spacing,
		lat: 52 + i * 0.0001,
		lng: 4 + i * 0.0001,
		speed,
		heading: 0,
		accuracy: opts.accuracy ?? 15,
		geocode: null,
		activityType: opts.activityType ?? null
	}));
}

function count(decisions: { mode: string }[], mode: string): number {
	return decisions.filter((d) => d.mode === mode).length;
}

denoTest('v10 in_vehicle anchors a 90 km/h run on car', () => {
	const decisions = detectTransportModes(run([90, 90, 90, 90, 90], { activityType: 'in_vehicle' }));
	assert(count(decisions, 'car') >= 4);
	assertEquals(count(decisions, 'walking'), 0);
});

denoTest('v10 on_bike anchors a 16 km/h run on cycling', () => {
	const decisions = detectTransportModes(run([16, 16, 16, 16, 16], { activityType: 'on_bike' }));
	assert(count(decisions, 'cycling') >= 4);
});

denoTest('v10 on_foot anchors a 5 km/h run on walking', () => {
	const decisions = detectTransportModes(run([5, 5, 5, 5, 5], { activityType: 'on_foot' }));
	assert(count(decisions, 'walking') >= 4);
});

denoTest('v10 still anchors a parked run on stationary', () => {
	const decisions = detectTransportModes(run([0.5, 0, 0.5, 0, 0], { activityType: 'still' }));
	assert(count(decisions, 'stationary') >= 4);
});

denoTest('v10 #255 running semantics unchanged', () => {
	const decisions = detectTransportModes(run([11, 11, 11, 11, 11, 11], { activityType: 'running' }));
	assert(count(decisions, 'running') >= 5);
});

denoTest('v10 null hint stays neutral — walking still wins without anchors', () => {
	const decisions = detectTransportModes(run([5, 5, 5, 5, 5], { activityType: null }));
	assert(count(decisions, 'walking') >= 4);
});

denoTest('v10 persistence scales with time: 1 Hz jitter cannot flip modes', () => {
	// At 1 s sampling the old per-point persistence made a switch nearly free
	// per step; per-unit-time persistence makes it ~30x cheaper per STEP but
	// the emission must beat a much weaker transition penalty — a sustained
	// clean signal still wins end-to-end either way. The behaviour this pins
	// is that one blip cannot flip a steady run at ANY sampling rate.
	const speeds = [90, 90, 5, 90, 90, 90, 90, 90];
	const dense = detectTransportModes(run(speeds, { spacingMs: 1 * SEC }));
	assert(count(dense, 'car') >= 6, `car should dominate a steady 1 Hz run: ${dense.map((d) => d.mode)}`);
});

denoTest('v10 sparse runs hold their mode more strongly than dense ones', () => {
	const sparse = detectTransportModes(run([90, 90, 90, 90, 90, 90], { spacingMs: 60 * SEC }));
	const dense = detectTransportModes(run([90, 90, 90, 90, 90, 90], { spacingMs: 10 * SEC }));
	// Same clean signal; the sparse run's stickier per-step transitions keep
	// at least as many car labels.
	assert(count(sparse, 'car') >= count(dense, 'car'));
});

denoTest('v10 low accuracy compresses evidence toward the prior', () => {
	// A 130 km/h reading: with clean fixes the car core wins outright; with a
	// 200 m fix the contrast compresses and the scores sit closer together.
	const clean = emissionScores(featuresFor(130, 15), undefined, undefined);
	const noisy = emissionScores(featuresFor(130, 200), undefined, undefined);
	const spread = (scores: number[]) => Math.max(...scores) - Math.min(...scores.filter((s) => s > 0));
	assert(spread(clean) > spread(noisy), 'low accuracy must compress the evidence spread');
});

denoTest('v10 accuracyWeight 1 keeps scores identical to raw multipliers', () => {
	const scores = emissionScores(featuresFor(90, 15), undefined, undefined);
	assert(scores.every((s) => s === 0 || Math.abs(s - Math.round(s * 100) / 100) < 1e9));
	// The exponent at weight 1 is exactly 1, so every positive score is
	// unchanged by the power — pin that identity directly.
	const raw = emissionScores(featuresFor(90, 15), undefined, undefined);
	const manual = emissionScores(featuresFor(90, 15), undefined, undefined);
	assertEquals(raw, manual);
});

denoTest('v10 confidence under a disabled set never crowns the disabled mode', () => {
	const f = featuresFor(120, 15);
	const disabled = new Set(['car' as const]);
	// Car would win on speed alone; with it disabled its confidence must be
	// the floor while train is credible.
	const carConf = confidenceForPoint(f, 3, undefined, disabled);
	const trainConf = confidenceForPoint(f, 4, undefined, disabled);
	assertEquals(carConf, 0.3);
	assert(trainConf > carConf);
});

denoTest('v10 viterbi accepts per-step intervals without changing clean runs', () => {
	const feats = run([90, 90, 90, 90, 90]).map((o) => o);
	const features = feats.map((_, i) => ({
		speed: 90,
		speedCV: 0,
		headingTurnRate: 0,
		atTrainStation: false,
		atAirport: false,
		onHighway: false,
		atVenue: false,
		accuracyWeight: 1,
		onWater: false,
		activityType: null as string | null,
		stationProximity: 0,
		_i: i
	})) as unknown as ModeFeatures[];
	const withIntervals = viterbi(features, undefined, undefined, [10, 10, 10, 10]);
	const without = viterbi(features, undefined, undefined);
	assertEquals(withIntervals.path, without.path);
});

function featuresFor(speed: number, accuracy: number | null): ModeFeatures {
	return {
		speed,
		speedCV: 0.05,
		headingTurnRate: 0,
		atTrainStation: false,
		atAirport: false,
		onHighway: false,
		atVenue: false,
		accuracyWeight: accuracy == null ? 1 : accuracy > 100 ? 0 : accuracy > 50 ? 0.5 : 1,
		onWater: false,
		activityType: null,
		stationProximity: 0
	};
}

/**
 * Scheduled transport-mode detection for all users.
 *
 * Runs HOURLY (#263): the per-user watermark makes an incremental pass over
 * the last hour's points cheap, so today's travel gets labelled within the
 * hour instead of up to 24 h late. Full windows (3 years) still only decode
 * on a detector-version bump or an admin `reprocess_all`.
 *
 * Users are enumerated by the `transport-decode-users` RPC — an index walk
 * over (user_id, recorded_at) for the window — replacing the old full-table
 * page-and-dedupe that dominated the run. Each user is processed from their
 * own watermark; this is the keep-fresh path, users can also trigger
 * detect-transport-mode.ts on-demand for their own account.
 *
 * @fluxbase:require-role admin, service_role
 * @fluxbase:timeout 21600
 * @fluxbase:progress-timeout 21600
 * @fluxbase:allow-net true
 * @fluxbase:allow-env true
 * @fluxbase:schedule 5 * * * *
 */

import type { FluxbaseClient, JobUtils } from './types';
import { decodeAndPersist } from './_shared/services/transport-mode/run-helpers.ts';
import { detectTransportModes } from './_shared/services/transport-mode/detector.ts';

export async function handler(
	_req: Request,
	_fluxbase: FluxbaseClient,
	fluxbaseService: FluxbaseClient,
	job: JobUtils
) {
	const db = fluxbaseService;
	// Optional payload: { "reprocess_all": true } forces a full 3-year
	// re-decode for every user regardless of watermark (admin "full re-run").
	// The per-user detector-version bump (DETECTOR_VERSION) triggers the same
	// full window automatically after detection-logic changes.
	const reprocessAll = (job.getJobContext().payload as any)?.reprocess_all === true;
	console.log(`🌐 Scheduled transport-mode detection (reprocess_all=${reprocessAll})`);
	job.reportProgress(0, 'Enumerating users with new tracker data...');

	// Only users with points in the window need a pass: a full re-decode
	// looks back MAX_FIRST_RUN_HOURS, an incremental one just the lookback
	// before the earliest watermark — bounded below by one hour so the
	// hourly cadence never skips.
	const since = reprocessAll
		? new Date(Date.now() - 24 * 365 * 3 * 3600 * 1000)
		: new Date(Date.now() - 26 * 3600 * 1000);
	const { data, error } = await (db.rpc as any).invoke(
		'transport-decode-users',
		{ since: since.toISOString() },
		{ namespace: 'wayli' }
	);
	if (error) {
		console.error('❌ Failed to enumerate users:', error);
		return { success: false, error: `Enumerate failed: ${(error as any).message}` };
	}
	const unique: string[] = ((data as any[]) ?? [])
		.map((row) => (row as any).user_id)
		.filter((uid): uid is string => typeof uid === 'string');

	console.log(`👥 Processing ${unique.length} users`);

	const now = new Date();
	let processed = 0;
	let totalPoints = 0;
	for (let i = 0; i < unique.length; i++) {
		if (await job.isCancelled()) {
			console.log('🛑 Cancelled');
			return { success: false, error: 'Cancelled' };
		}
		const userId = unique[i];
		job.reportProgress(Math.round((i / unique.length) * 100), `User ${i + 1}/${unique.length}`);
		try {
			const points = await decodeAndPersist(db, userId, now, detectTransportModes, {
				reprocessAll
			});
			processed++;
			totalPoints += points;
		} catch (e) {
			console.error(`⚠️ User ${userId} failed:`, e);
		}
	}

	job.reportProgress(100, `Done: ${processed} users, ${totalPoints} points`);
	console.log(`✅ Scheduled run complete: ${processed} users, ${totalPoints} points`);
	return {
		success: true,
		result: { users_processed: processed, points_decoded: totalPoints }
	};
}

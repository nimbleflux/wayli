// src/lib/services/api/service-adapter.ts
// Service adapter that uses Fluxbase SDK edge functions

import type { AuthSession } from '@nimbleflux/fluxbase-sdk';
import type { PublicServerSettings, AdminSettingsResponse } from '$lib/types/settings.types';
import { mapIdBatches } from '$lib/utils/id-batches';

export interface ServiceAdapterConfig {
	session: AuthSession;
}

export class ServiceAdapter {
	private session: AuthSession;

	constructor(config: ServiceAdapterConfig) {
		this.session = config.session;
	}

	/**
	 * Generic method to call edge functions using Fluxbase SDK
	 */
	async callApi<T = unknown>(
		endpoint: string,
		options: {
			method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
			body?: unknown;
			params?: Record<string, string>;
		} = {}
	): Promise<T> {
		const { method = 'GET', body, params } = options;

		// Convert slash-separated endpoints to hyphen-separated for Edge Functions
		// e.g., 'trips/locations' → 'trips-locations'
		const edgeFunctionName = endpoint.replace(/\//g, '-');

		// Build URL with query parameters if provided
		let url = edgeFunctionName;
		if (params && Object.keys(params).length > 0) {
			const queryString = new URLSearchParams(params).toString();
			url = `${edgeFunctionName}?${queryString}`;
		}

		// Get Fluxbase client
		const { fluxbase } = await import('$lib/fluxbase');

		// Invoke the edge function
		const { data, error } = await fluxbase.functions.invoke(url, {
			method,
			...(body !== undefined ? { body } : {})
		});

		if (error) {
			throw new Error(error.message || 'Edge function call failed');
		}

		// Unwrap nested data structure
		// Edge functions return: { success: true, data: { ... } }
		if (data && typeof data === 'object' && 'data' in data) {
			return (data as any).data as T;
		}

		return data as T;
	}

	// Convenience methods for common operations

	/**
	 * Auth Profile Operations - Direct SDK Access
	 */
	async getProfile() {
		const { fluxbase } = await import('$lib/fluxbase');

		// Get user email and metadata from auth
		const { data: userData } = await fluxbase.auth.getUser();
		if (!userData || !userData.user) {
			throw new Error('User not authenticated');
		}

		// Extract metadata from auth user (set during signup)
		const userMetadata = (userData.user.metadata ?? {}) as Record<string, any>;

		// Get profile data from user_profiles table
		const { data: profile, error } = await fluxbase
			.from<Record<string, any>>('user_profiles')
			.select('*')
			.eq('id', userData.user.id)
			.single();

		if (error) {
			throw new Error(error.message || 'Failed to fetch profile');
		}

		// Combine auth and profile data, using auth metadata as fallback
		// This handles cases where the database trigger didn't populate the profile
		return {
			...profile,
			email: userData.user.email,
			// Use profile values if available, otherwise fall back to auth metadata
			first_name: profile?.first_name || userMetadata.first_name || '',
			last_name: profile?.last_name || userMetadata.last_name || '',
			full_name: profile?.full_name || userMetadata.full_name || ''
		};
	}

	async updateProfile(profile: Record<string, unknown>) {
		const { fluxbase } = await import('$lib/fluxbase');

		// Get user ID
		const { data: userData } = await fluxbase.auth.getUser();
		if (!userData || !userData.user) {
			throw new Error('User not authenticated');
		}

		// Whitelist allowed columns to prevent privilege escalation (e.g. role='admin')
		const ALLOWED_COLUMNS = new Set([
			'first_name',
			'last_name',
			'username',
			'home_address',
			'home_address_skipped',
			'avatar_url',
			'cover_photo_url'
		]);

		// Separate email from profile fields
		const { email, ...rawFields } = profile;

		// Filter to only allowed columns
		const profileFields: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(rawFields)) {
			if (ALLOWED_COLUMNS.has(key)) {
				profileFields[key] = value;
			}
		}

		// Update email in auth if provided
		if (email && typeof email === 'string') {
			const { error: emailError } = await fluxbase.auth.updateUser({ email });
			if (emailError) {
				throw new Error(`Failed to update email: ${emailError.message}`);
			}
		}

		// Update profile fields in user_profiles table
		if (Object.keys(profileFields).length > 0) {
			const { error: profileError } = await fluxbase
				.from<Record<string, any>>('user_profiles')
				.update(profileFields)
				.eq('id', userData.user.id);

			if (profileError) {
				throw new Error(`Failed to update profile: ${profileError.message}`);
			}
		}

		return { message: 'Profile updated successfully' };
	}

	async getPreferences() {
		const { fluxbase } = await import('$lib/fluxbase');

		// Get user ID
		const { data: userData } = await fluxbase.auth.getUser();
		if (!userData || !userData.user) {
			throw new Error('User not authenticated');
		}

		// Get preferences from user_preferences table. Use maybeSingle so a
		// missing row (new user with no preferences yet) returns null instead
		// of throwing "No rows found" — which would abort loadUserData and
		// leave the profile null, breaking the entire account-settings page.
		const { data: preferences, error } = await fluxbase
			.from<Record<string, any>>('user_preferences')
			.select('*')
			.eq('id', userData.user.id)
			.maybeSingle();

		if (error) {
			throw new Error(error.message || 'Failed to fetch preferences');
		}

		return preferences ?? {};
	}

	async updatePreferences(preferences: Record<string, unknown>) {
		const { fluxbase } = await import('$lib/fluxbase');

		// Get user ID
		const { data: userData } = await fluxbase.auth.getUser();
		if (!userData || !userData.user) {
			throw new Error('User not authenticated');
		}

		// Update preferences in user_preferences table
		const { error } = await fluxbase
			.from<Record<string, any>>('user_preferences')
			.update({
				...preferences,
				updated_at: new Date().toISOString()
			})
			.eq('id', userData.user.id);

		if (error) {
			throw new Error(error.message || 'Failed to update preferences');
		}

		return { message: 'Preferences updated successfully' };
	}

	async updatePassword(password: string) {
		const { fluxbase } = await import('$lib/fluxbase');

		// Update password using SDK (runtime accepts password even if types don't show it)
		const { error } = await fluxbase.auth.updateUser({ password } as any);

		if (error) {
			throw new Error(error.message || 'Failed to update password');
		}

		return { message: 'Password updated successfully' };
	}

	/**
	 * Two-Factor Authentication Operations - Fluxbase SDK
	 */
	async setup2FA() {
		const { fluxbase } = await import('$lib/fluxbase');
		const QRCode = await import('qrcode');

		const { data, error } = await fluxbase.auth.setup2FA();

		if (error) {
			throw new Error(error.message || 'Failed to setup 2FA');
		}

		if (!data) {
			throw new Error('No setup data returned');
		}

		// SDK returns: { id: string, type: 'totp', totp: { qr_code, secret, uri } }
		// Components expect: { qr_code, secret, uri }

		// Replace "Fluxbase" with "Wayli" in the TOTP URI
		const originalUri = data.totp.uri;
		const customUri = originalUri.replace(/Fluxbase/g, 'Wayli');

		// Generate a new QR code with the custom issuer name
		const customQrCode = await QRCode.default.toDataURL(customUri);

		return {
			qr_code: customQrCode,
			secret: data.totp.secret,
			uri: customUri
		};
	}

	async enable2FA(code: string) {
		const { fluxbase } = await import('$lib/fluxbase');

		const { data, error } = await fluxbase.auth.enable2FA(code);

		if (error) {
			throw new Error(error.message || 'Failed to enable 2FA');
		}

		if (!data) {
			throw new Error('No response data returned');
		}

		// SDK returns: { success: boolean, backup_codes: string[], message: string }
		// Components expect: { backup_codes: string[], message?: string }
		if (!data.success) {
			throw new Error(data.message || 'Failed to enable 2FA');
		}

		return {
			backup_codes: data.backup_codes,
			message: data.message
		};
	}

	async disable2FA(password: string) {
		const { fluxbase } = await import('$lib/fluxbase');

		const { data, error } = await fluxbase.auth.disable2FA(password);

		if (error) {
			throw new Error(error.message || 'Failed to disable 2FA');
		}

		if (!data) {
			throw new Error('No response data returned');
		}

		// SDK returns: { id: string }
		// Components expect: { success: boolean, message?: string }
		return {
			success: true,
			message: 'Two-factor authentication disabled successfully'
		};
	}

	async get2FAStatus() {
		const { fluxbase } = await import('$lib/fluxbase');

		const { data, error } = await fluxbase.auth.get2FAStatus();

		if (error) {
			throw new Error(error.message || 'Failed to get 2FA status');
		}

		if (!data) {
			throw new Error('No status data returned');
		}

		// SDK returns: { all: Factor[], totp: Factor[] }
		// Components expect: { totp_enabled: boolean }
		return {
			totp_enabled: data.totp && data.totp.length > 0
		};
	}

	async verify2FA(request: { mfa_token: string; code: string; user_id?: string }) {
		const { fluxbase } = await import('$lib/fluxbase');

		const { data, error } = await fluxbase.auth.verify2FA(request);

		if (error) {
			throw new Error(error.message || 'Failed to verify 2FA code');
		}

		if (!data) {
			throw new Error('No verification response returned');
		}

		// SDK returns: { access_token, refresh_token, user, ... }
		return data;
	}

	/**
	 * Trips Operations - Direct SDK Access
	 */
	private async calculateTripDistance(
		userId: string,
		startDate: string,
		endDate: string
	): Promise<number> {
		const { fluxbase } = await import('$lib/fluxbase');

		const sd = (startDate || '').slice(0, 10);
		const ed = (endDate || '').slice(0, 10);

		let total = 0;
		let offset = 0;

		while (true) {
			const { data, error } = await fluxbase
				.from<Record<string, any>>('tracker_data')
				.select('distance')
				.eq('user_id', userId)
				.gte('recorded_at', `${sd}T00:00:00Z`)
				.lte('recorded_at', `${ed}T23:59:59Z`)
				.not('country_code', 'is', null)
				.range(offset, offset + 999);

			if (error || !data) break;

			total += data.reduce(
				(sum: number, row: Record<string, any>) =>
					sum + (typeof row.distance === 'number' ? row.distance : 0),
				0
			);

			if (data.length < 1000) break;
			offset += 1000;
		}

		return total;
	}

	async getTrips(options?: { limit?: number; offset?: number; search?: string }) {
		const { fluxbase } = await import('$lib/fluxbase');

		// Get user ID
		const { data: userData } = await fluxbase.auth.getUser();
		if (!userData || !userData.user) {
			throw new Error('User not authenticated');
		}

		const limit = options?.limit || 50;
		const offset = options?.offset || 0;
		const search = options?.search || '';

		let query = fluxbase
			.from<Record<string, any>>('trips')
			.select('*')
			.eq('user_id', userData.user.id)
			.in('status', ['active', 'planned', 'completed'])
			.order('created_at', { ascending: false });

		// Add search filter if provided
		if (search) {
			query = query.or(
				`title.ilike.%${search}%,description.ilike.%${search}%,labels.cs.{${search}}`
			);
		}

		// Add pagination
		query = query.range(offset, offset + limit - 1);

		const { data: trips, error } = await query;

		if (error) {
			throw new Error(error.message || 'Failed to fetch trips');
		}

		return trips || [];
	}

	async createTrip(trip: Record<string, unknown>) {
		const { fluxbase } = await import('$lib/fluxbase');

		// Get user ID
		const { data: userData } = await fluxbase.auth.getUser();
		if (!userData || !userData.user) {
			throw new Error('User not authenticated');
		}

		// Validate required fields
		if (!trip.title) {
			throw new Error('Missing required field: title');
		}

		// Create trip
		const { data: newTrip, error: createError } = await fluxbase
			.from<Record<string, any>>('trips')
			.insert({
				user_id: userData.user.id,
				title: trip.title,
				description: trip.description || '',
				start_date: trip.start_date || null,
				end_date: trip.end_date || null,
				status: trip.status || 'planned',
				tags: trip.tags || [],
				metadata: trip.metadata || {}
			})
			.select()
			.single();

		if (createError || !newTrip) {
			throw new Error(createError?.message || 'Failed to create trip');
		}

		// Calculate distance if dates provided
		if (newTrip.start_date && newTrip.end_date) {
			const distanceTraveled = await this.calculateTripDistance(
				userData.user.id,
				newTrip.start_date,
				newTrip.end_date
			);

			const { error: updateError } = await fluxbase
				.from<Record<string, any>>('trips')
				.update({
					metadata: {
						...(newTrip.metadata || {}),
						distanceTraveled
					}
				})
				.eq('id', newTrip.id);

			if (!updateError) {
				newTrip.metadata = { ...(newTrip.metadata || {}), distanceTraveled };
			}
		}

		return newTrip;
	}

	async updateTrip(trip: Record<string, unknown>) {
		const { fluxbase } = await import('$lib/fluxbase');

		// Get user ID
		const { data: userData } = await fluxbase.auth.getUser();
		if (!userData || !userData.user) {
			throw new Error('User not authenticated');
		}

		// Validate required fields
		if (!trip.id) {
			throw new Error('Missing required field: id');
		}

		// Verify trip belongs to user
		const { data: existingTrip, error: fetchError } = await fluxbase
			.from<Record<string, any>>('trips')
			.select('id')
			.eq('id', trip.id)
			.eq('user_id', userData.user.id)
			.single();

		if (fetchError || !existingTrip) {
			throw new Error('Trip not found');
		}

		// Update trip
		const { data: updatedTrip, error: updateError } = await fluxbase
			.from<Record<string, any>>('trips')
			.update({
				title: trip.title,
				description: trip.description,
				start_date: trip.start_date,
				end_date: trip.end_date,
				status: trip.status,
				tags: trip.tags,
				metadata: trip.metadata,
				updated_at: new Date().toISOString()
			})
			.eq('id', trip.id)
			.eq('user_id', userData.user.id)
			.select()
			.single();

		if (updateError || !updatedTrip) {
			throw new Error(updateError?.message || 'Failed to update trip');
		}

		// Calculate distance if dates provided
		if (updatedTrip.start_date && updatedTrip.end_date) {
			const distanceTraveled = await this.calculateTripDistance(
				userData.user.id,
				updatedTrip.start_date,
				updatedTrip.end_date
			);

			const { error: distanceUpdateError } = await fluxbase
				.from<Record<string, any>>('trips')
				.update({
					metadata: {
						...(updatedTrip.metadata || {}),
						distanceTraveled
					}
				})
				.eq('id', updatedTrip.id);

			if (!distanceUpdateError) {
				updatedTrip.metadata = { ...(updatedTrip.metadata || {}), distanceTraveled };
			}
		}

		return updatedTrip;
	}

	async getTripsLocations(options?: {
		startDate?: string;
		endDate?: string;
		limit?: number;
		offset?: number;
		includeTrackerData?: boolean;
		includeLocations?: boolean;
		includePOIs?: boolean;
	}) {
		const { fluxbase } = await import('$lib/fluxbase');

		// Get user ID
		const { data: userData } = await fluxbase.auth.getUser();
		if (!userData || !userData.user) {
			throw new Error('User not authenticated');
		}

		const result: Record<string, any> = {};
		const limit = options?.limit || 1000;
		const offset = options?.offset || 0;

		// Fetch tracker data if requested
		if (options?.includeTrackerData) {
			let query = fluxbase
				.from<Record<string, any>>('tracker_data')
				.select('*')
				.eq('user_id', userData.user.id)
				.order('recorded_at', { ascending: false })
				.range(offset, offset + limit - 1);

			if (options?.startDate) {
				query = query.gte('recorded_at', `${options.startDate}T00:00:00Z`);
			}
			if (options?.endDate) {
				query = query.lte('recorded_at', `${options.endDate}T23:59:59Z`);
			}

			const { data: trackerData } = await query;
			result.tracker_data = trackerData || [];
		}

		// Fetch locations if requested (assuming there's a locations table)
		if (options?.includeLocations) {
			let query = fluxbase
				.from<Record<string, any>>('locations')
				.select('*')
				.eq('user_id', userData.user.id)
				.order('created_at', { ascending: false })
				.range(offset, offset + limit - 1);

			if (options?.startDate) {
				query = query.gte('created_at', `${options.startDate}T00:00:00Z`);
			}
			if (options?.endDate) {
				query = query.lte('created_at', `${options.endDate}T23:59:59Z`);
			}

			const { data: locations } = await query;
			result.locations = locations || [];
		}

		// Fetch POIs if requested (assuming there's a poi_visits table)
		if (options?.includePOIs) {
			let query = fluxbase
				.from<Record<string, any>>('poi_visits')
				.select('*')
				.eq('user_id', userData.user.id)
				.order('visited_at', { ascending: false })
				.range(offset, offset + limit - 1);

			if (options?.startDate) {
				query = query.gte('visited_at', `${options.startDate}T00:00:00Z`);
			}
			if (options?.endDate) {
				query = query.lte('visited_at', `${options.endDate}T23:59:59Z`);
			}

			const { data: pois } = await query;
			result.pois = pois || [];
		}

		return result;
	}

	async getSuggestedTrips(options?: { limit?: number; offset?: number }) {
		const { fluxbase } = await import('$lib/fluxbase');

		// Get user ID
		const { data: userData } = await fluxbase.auth.getUser();
		if (!userData || !userData.user) {
			throw new Error('User not authenticated');
		}

		const limit = options?.limit || 50;
		const offset = options?.offset || 0;

		// Query trips with status='pending' (suggested trips) with count
		const {
			data: trips,
			error,
			count
		} = await fluxbase
			.from<Record<string, any>>('trips')
			.select('*', { count: 'exact' })
			.eq('user_id', userData.user.id)
			.eq('status', 'pending')
			.order('created_at', { ascending: false })
			.range(offset, offset + limit - 1);

		if (error) {
			throw new Error(error.message || 'Failed to fetch suggested trips');
		}

		// Return in the format the UI expects
		return {
			trips: trips || [],
			total: count || 0,
			limit,
			offset
		};
	}

	async clearAllSuggestedTrips() {
		const { fluxbase } = await import('$lib/fluxbase');

		// Get user ID
		const { data: userData } = await fluxbase.auth.getUser();
		if (!userData || !userData.user) {
			throw new Error('User not authenticated');
		}

		// Delete all pending and rejected trips
		const { error } = await fluxbase
			.from<Record<string, any>>('trips')
			.delete()
			.eq('user_id', userData.user.id)
			.in('status', ['pending', 'rejected']);

		if (error) {
			throw new Error(error.message || 'Failed to clear suggested trips');
		}

		return { message: 'Suggested trips cleared successfully' };
	}

	async approveSuggestedTrips(
		tripIds: string[],
		preGeneratedImages?: Record<string, { image_url: string; attribution?: unknown }>
	) {
		console.log('📤 [SERVICE] Calling approveSuggestedTrips with:', tripIds);
		console.log('📤 [SERVICE] Pre-generated images data:', preGeneratedImages);

		const { fluxbase } = await import('$lib/fluxbase');

		// Get user ID
		const { data: userData } = await fluxbase.auth.getUser();
		if (!userData || !userData.user) {
			throw new Error('User not authenticated');
		}

		// Fetch trips to approve
		const tripsArray = await mapIdBatches(tripIds, async (batch) => {
			const { data, error: fetchError } = await fluxbase
				.from<Record<string, any>>('trips')
				.select('*')
				.eq('user_id', userData.user.id)
				.in('id', batch);
			if (fetchError) {
				throw new Error(fetchError.message || 'Failed to fetch trips');
			}
			return (data as unknown as Record<string, any>[]) ?? [];
		});
		if (tripsArray.length === 0) {
			throw new Error('No trips found to approve');
		}

		// Update each trip
		const approvedTrips = [];
		for (const trip of tripsArray) {
			// Calculate distance if dates are available
			let distanceTraveled = 0;
			if (trip.start_date && trip.end_date) {
				distanceTraveled = await this.calculateTripDistance(
					userData.user.id,
					trip.start_date,
					trip.end_date
				);
			}

			// Prepare metadata update
			const updatedMetadata = {
				...(trip.metadata || {}),
				distanceTraveled
			};

			// Add pre-generated image attribution to metadata if available
			let imageUrl: string | undefined;
			if (preGeneratedImages && preGeneratedImages[trip.id]) {
				imageUrl = preGeneratedImages[trip.id].image_url;
				updatedMetadata.image_attribution = preGeneratedImages[trip.id].attribution;
			}

			// Update trip status to 'completed', image_url, and metadata
			const updateData: Record<string, unknown> = {
				status: 'completed',
				metadata: updatedMetadata,
				updated_at: new Date().toISOString()
			};

			// Set image_url on the trip record if we have one
			if (imageUrl) {
				updateData.image_url = imageUrl;
			}

			const { data: updatedTrip, error: updateError } = await fluxbase
				.from<Record<string, any>>('trips')
				.update(updateData)
				.eq('id', trip.id)
				.eq('user_id', userData.user.id)
				.select()
				.single();

			if (updateError || !updatedTrip) {
				console.error(`Failed to approve trip ${trip.id}:`, updateError);
				approvedTrips.push({ tripId: trip.id, success: false, error: updateError?.message });
				continue;
			}

			approvedTrips.push({ tripId: updatedTrip.id, success: true, trip: updatedTrip });
		}

		const result = { results: approvedTrips, approved: approvedTrips.filter((t) => t.success) };
		console.log('📥 [SERVICE] approveSuggestedTrips result:', result);

		// Trigger jobs if any trips were approved successfully
		const successfullyApproved = approvedTrips.filter((t) => t.success);
		if (successfullyApproved.length > 0) {
			// 1. Queue sync-trip-embeddings job for the approved trips (only if AI is enabled)
			const aiEnabled = await this.isAIEnabled();
			if (aiEnabled) {
				try {
					console.log('🔗 [SERVICE] Queueing sync-trip-embeddings job for approved trips...');
					const { data: embedJob, error: embedError } = await fluxbase.jobs.submit(
						'sync-trip-embeddings',
						{},
						{
							namespace: 'wayli',
							priority: 5
						}
					);

					if (embedError) {
						console.warn(
							'⚠️ [SERVICE] Failed to queue sync-trip-embeddings job:',
							embedError.message
						);
					} else {
						console.log(
							'✅ [SERVICE] sync-trip-embeddings job queued:',
							(embedJob as any)?.job_id || 'unknown'
						);
					}
				} catch (embedQueueError) {
					// Non-fatal - log but don't fail the approval
					console.warn('⚠️ [SERVICE] Error queueing sync-trip-embeddings job:', embedQueueError);
				}
			} else {
				console.log('🔗 [SERVICE] Skipping sync-trip-embeddings - AI not enabled');
			}

			// 2. Run incremental place visit detection
			try {
				console.log('[SERVICE] Running incremental place visit detection...');
				(fluxbase.rpc as any)
					.invoke('detect-place-visits-incremental', { user_id: null }, { namespace: 'wayli' })
					.catch((err: Error) =>
						console.warn('[SERVICE] Failed to run place visit detection:', err)
					);
			} catch (refreshError) {
				// Non-fatal - log but don't fail the approval
				console.warn('[SERVICE] Error running place visit detection:', refreshError);
			}
		}

		return result;
	}

	async generateSuggestedTripImages(
		suggestedTripIds: string[]
	): Promise<{ results: SuggestedImageResult[] }> {
		console.log('📤 [SERVICE] Calling generateSuggestedTripImages with:', suggestedTripIds);
		const results: SuggestedImageResult[] = [];
		for (const tripId of suggestedTripIds) {
			try {
				const result = await this.suggestTripImages(tripId);
				// The Edge Function returns { success: true, data: { ... } }
				const data =
					result && typeof result === 'object' && 'data' in result ? (result as any).data : result;

				// Type guard for data
				const imageUrl =
					data && typeof data === 'object' && 'suggestedImageUrl' in data
						? (data as { suggestedImageUrl?: string }).suggestedImageUrl
						: undefined;
				const attribution =
					data && typeof data === 'object' && 'attribution' in data
						? (data as { attribution?: unknown }).attribution
						: undefined;
				const analysis =
					data && typeof data === 'object' && 'analysis' in data
						? (data as { analysis?: unknown }).analysis
						: undefined;
				results.push({
					suggested_trip_id: tripId,
					success: !!imageUrl,
					image_url: imageUrl,
					attribution,
					analysis
				});
			} catch (error) {
				results.push({
					suggested_trip_id: tripId,
					success: false,
					error: error instanceof Error ? error.message : String(error)
				});
			}
		}
		const aggregated = { results };
		console.log('📥 [SERVICE] generateSuggestedTripImages aggregated results:', aggregated);
		return aggregated;
	}

	async rejectSuggestedTrips(tripIds: string[]) {
		const { fluxbase } = await import('$lib/fluxbase');

		// Get user ID
		const { data: userData } = await fluxbase.auth.getUser();
		if (!userData || !userData.user) {
			throw new Error('User not authenticated');
		}

		// Update trips status to 'rejected'. One request per batch of ids: a
		// list this long does not fit in a query string (see mapIdBatches).
		const rejectedTrips = await mapIdBatches(tripIds, async (batch) => {
			const { data, error } = await fluxbase
				.from<Record<string, any>>('trips')
				.update({
					status: 'rejected',
					updated_at: new Date().toISOString()
				})
				.eq('user_id', userData.user.id)
				.in('id', batch)
				.select();

			if (error) {
				throw new Error(error.message || 'Failed to reject trips');
			}
			return (data as unknown as Record<string, any>[] | null) ?? [];
		});

		return { rejected: rejectedTrips };
	}

	async createTripFromSuggestion(suggestedTripId: string) {
		const { fluxbase } = await import('$lib/fluxbase');

		// Get user ID
		const { data: userData } = await fluxbase.auth.getUser();
		if (!userData || !userData.user) {
			throw new Error('User not authenticated');
		}

		// Fetch the suggested trip
		const { data: trip, error: fetchError } = await fluxbase
			.from<Record<string, any>>('trips')
			.select('*')
			.eq('id', suggestedTripId)
			.eq('user_id', userData.user.id)
			.eq('status', 'pending')
			.single();

		if (fetchError || !trip) {
			throw new Error('Suggested trip not found');
		}

		// Calculate distance if dates are available
		let distanceTraveled = 0;
		if (trip.start_date && trip.end_date) {
			distanceTraveled = await this.calculateTripDistance(
				userData.user.id,
				trip.start_date,
				trip.end_date
			);
		}

		// Update trip status to 'active' and add distance
		const { data: activeTrip, error: updateError } = await fluxbase
			.from<Record<string, any>>('trips')
			.update({
				status: 'completed',
				metadata: {
					...(trip.metadata || {}),
					distanceTraveled
				},
				updated_at: new Date().toISOString()
			})
			.eq('id', suggestedTripId)
			.eq('user_id', userData.user.id)
			.select()
			.single();

		if (updateError) {
			throw new Error(updateError?.message || 'Failed to create trip from suggestion');
		}

		return activeTrip;
	}

	// Note: Removed generateTripImages method since images are now generated during trip approval

	async suggestTripImages(tripIdOrDateRange: string | { start_date: string; end_date: string }) {
		const body =
			typeof tripIdOrDateRange === 'string' ? { trip_id: tripIdOrDateRange } : tripIdOrDateRange;

		return this.callApi('trips-suggest-image', {
			method: 'POST',
			body
		});
	}

	/**
	 * Export Operations (now using centralized jobs system)
	 */
	async getExportJobs(options?: { limit?: number; offset?: number }) {
		const { fluxbase } = await import('$lib/fluxbase');

		try {
			// Fetch jobs with all statuses to include completed exports
			// Use includeResult: true for completed jobs to get the file_path for download links
			const [completedResult, runningResult, pendingResult, failedResult] = await Promise.all([
				fluxbase.jobs.list({
					namespace: 'wayli',
					status: 'completed',
					limit: options?.limit || 50,
					includeResult: true
				}),
				fluxbase.jobs.list({ namespace: 'wayli', status: 'running', limit: 20 }),
				fluxbase.jobs.list({ namespace: 'wayli', status: 'pending', limit: 20 }),
				fluxbase.jobs.list({ namespace: 'wayli', status: 'failed', limit: 20 })
			]);

			// Helper to safely extract array from response
			const toArray = (data: any): any[] => {
				if (!data) return [];
				if (Array.isArray(data)) return data;
				if (data.jobs && Array.isArray(data.jobs)) return data.jobs;
				return [];
			};

			const completedJobs = toArray(completedResult.data);
			const runningJobs = toArray(runningResult.data);
			const pendingJobs = toArray(pendingResult.data);
			const failedJobs = toArray(failedResult.data);

			// Combine all jobs and filter for data-export only (client-side)
			const allJobs = [...completedJobs, ...runningJobs, ...pendingJobs, ...failedJobs].filter(
				(job) => job.job_name === 'data-export'
			);

			// Sort by created_at descending
			allJobs.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

			console.log('[ServiceAdapter] getExportJobs:', allJobs.length, 'data-export jobs');
			return allJobs;
		} catch (error) {
			console.error('[ServiceAdapter] getExportJobs error:', error);
			throw error;
		}
	}

	async createExportJob(exportData: Record<string, unknown>) {
		// Use createJob with export type
		// Note: job_name uses hyphen (data-export), matching the filename
		return this.createJob({
			type: 'data-export',
			data: exportData
		});
	}

	async createImportJob(
		file: File,
		format: string,
		onUploadProgress?: (progress: number) => void
	): Promise<{ jobId: string }> {
		try {
			const fileSizeMB = file.size / (1024 * 1024);
			console.log(`📁 [SERVICE] Uploading file: ${fileSizeMB.toFixed(2)}MB`);

			// Generate unique filename
			const timestamp = Date.now();
			const fileName = `${this.session?.user?.id}/${timestamp}-${file.name}`;

			console.log(`📤 [SERVICE] Uploading to storage: ${fileName}`);

			// Get Fluxbase client
			const { fluxbase } = await import('$lib/fluxbase');

			// Convert File to Blob to ensure correct Content-Type and metadata
			console.log('🔍 [SERVICE] Converting File to Blob for upload');
			const arrayBuffer = await file.arrayBuffer();
			const fileBlob = new Blob([arrayBuffer], { type: file.type });

			console.log('🔍 [SERVICE] Upload options:', {
				storagePath: fileName,
				fileType: file.type,
				fileSize: file.size,
				blobType: fileBlob.type,
				metadata: {
					mimetype: file.type,
					size: file.size.toString()
				}
			});

			// Upload directly to Fluxbase storage with proper metadata
			// This ensures the RLS policy can validate the upload correctly
			const { data, error: uploadError } = await fluxbase.storage
				.from('temp-files')
				.upload(fileName, fileBlob, {
					contentType: file.type,
					upsert: false,
					metadata: {
						mimetype: file.type,
						size: file.size.toString()
					}
				});

			if (uploadError) {
				console.error('❌ [SERVICE] File upload failed:', uploadError);
				const message =
					typeof uploadError === 'object' && uploadError && 'message' in uploadError
						? (uploadError as { message: string }).message
						: String(uploadError);
				throw new Error(`File upload failed: ${message}`);
			}

			console.log('✅ [SERVICE] File uploaded successfully');

			// Create import job via edge function
			const response = await fluxbase.functions.invoke('import', {
				body: {
					storage_path: fileName,
					file_name: file.name,
					file_size: file.size,
					format: format
				}
			});

			if (response.error) {
				console.error('❌ [SERVICE] Import job creation failed:', response.error);
				throw new Error(`Import job creation failed: ${response.error.message}`);
			}

			const result = response.data as {
				success: boolean;
				data: { success: boolean; data: { jobId: string }; message: string };
				message: string;
			};

			if (!result.success) {
				throw new Error(`Import job creation failed: ${result.message || 'Unknown error'}`);
			}

			// The Edge Function response is nested: { success: true, data: { success: true, data: { jobId: string } } }
			const jobData = result.data;
			if (!jobData.success || !jobData.data?.jobId) {
				throw new Error(`Import job creation failed: Invalid response structure`);
			}

			console.log('✅ [SERVICE] Import job created successfully:', jobData.data.jobId);
			return { jobId: jobData.data.jobId };
		} catch (error) {
			console.error('❌ [SERVICE] Error in createImportJob:', error);
			throw error;
		}
	}

	async getImportProgress() {
		// Get all import jobs for the current user
		return this.getJobs({ type: 'data_import' });
	}

	/**
	 * Geocoding Operations - Direct Pelias API Call
	 */
	async searchGeocode(query: string) {
		// Call Pelias API directly from client. The autocomplete endpoint only
		// matches token prefixes, so a complete "street, city, region" phrase
		// can legitimately return zero hits (#205) — retry the same text
		// against the full search endpoint before reporting no results.
		const endpoint = import.meta.env.PUBLIC_PELIAS_ENDPOINT || 'https://pelias.wayli.app';
		let data = await this.peliasRequest(endpoint, '/v1/autocomplete', query);
		if (!data?.features?.length) {
			data = await this.peliasRequest(endpoint, '/v1/search', query);
		}
		// Final fallback: an address whose house number isn't in the data (the
		// street exists but the number was never mapped) returns nothing. Strip
		// the leading house number and offer the street instead so the user can
		// still select a sensible home location (#205). The remainder must
		// contain a comma — "11 Beecroft Street, Huskisson" — so digit-leading
		// non-address queries ("24 hour gym Sydney") can't misfire.
		const houseNumberMatch = query.trim().match(/^\d+[A-Za-z]?\s+([^,]+,.+)$/);
		if (!data?.features?.length && houseNumberMatch) {
			data = await this.peliasRequest(endpoint, '/v1/search', houseNumberMatch[1]);
		}

		// Transform Pelias GeoJSON response to a simpler format for compatibility
		if (data?.features && Array.isArray(data.features)) {
			return data.features.map((feature: any) => {
				const lat = feature.geometry?.coordinates?.[1];
				const lon = feature.geometry?.coordinates?.[0];
				return {
					display_name: feature.properties?.label || '',
					lat,
					lon,
					// Read by the account-settings page and trip generation
					coordinates: { lat, lng: lon },
					name: feature.properties?.name,
					layer: feature.properties?.layer,
					category: feature.properties?.category,
					confidence: feature.properties?.confidence,
					// Include addendum for OSM venue data (leisure, amenity, tourism, etc.)
					addendum: feature.properties?.addendum,
					address: {
						city: feature.properties?.locality,
						state: feature.properties?.region,
						country: feature.properties?.country,
						country_code: feature.properties?.country_a,
						postcode: feature.properties?.postalcode,
						road: feature.properties?.street,
						house_number: feature.properties?.housenumber
					}
				};
			});
		}

		return [];
	}

	/**
	 * Reverse geocode a coordinate pair into a label + address summary.
	 * Used to enrich manually entered home coordinates (#205): the label and
	 * address (city) make the manual location fully equivalent to a geocoded
	 * one (blue circle, city-based trip detection). Never throws — a failed
	 * lookup must not block saving the coordinates; callers fall back to the
	 * plain "lat, lng" label.
	 */
	async reverseGeocode(
		lat: number,
		lng: number
	): Promise<{ label: string; address: Record<string, string>; layer?: string } | null> {
		try {
			const endpoint = import.meta.env.PUBLIC_PELIAS_ENDPOINT || 'https://pelias.wayli.app';
			const url = `${endpoint}/v1/reverse?point.lat=${lat}&point.lon=${lng}&size=1`;

			const response = await fetch(url, {
				headers: {
					'X-Client-App': 'WayliApp/1.0',
					Accept: 'application/json'
				},
				// Enrichment must never hold up a profile save
				signal: AbortSignal.timeout(5000)
			});
			if (!response.ok) return null;

			const data = await response.json();
			const feature = data?.features?.[0];
			if (!feature?.properties) return null;

			const props = feature.properties;
			return {
				label: props.label || '',
				address: {
					city: props.locality,
					state: props.region,
					country: props.country,
					country_code: props.country_a,
					postcode: props.postalcode,
					road: props.street,
					house_number: props.housenumber
				},
				layer: props.layer
			};
		} catch {
			return null;
		}
	}

	/**
	 * GET a Pelias autocomplete/search endpoint and return the parsed JSON
	 */
	private async peliasRequest(endpoint: string, path: string, query: string) {
		const url = `${endpoint}${path}?text=${encodeURIComponent(query)}&size=10`;

		const response = await fetch(url, {
			headers: {
				'X-Client-App': 'WayliApp/1.0',
				Accept: 'application/json'
			}
		});

		if (!response.ok) {
			throw new Error('Geocoding search failed');
		}

		return response.json();
	}

	async getExportDownloadUrl(jobId: string) {
		const { fluxbase } = await import('$lib/fluxbase');

		// Get user ID
		const { data: userData } = await fluxbase.auth.getUser();
		if (!userData || !userData.user) {
			throw new Error('User not authenticated');
		}

		// Fetch the job using Jobs API
		const { data: job, error: jobError } = await fluxbase.jobs.get(jobId);

		if (jobError || !job) {
			console.error('[ServiceAdapter] getExportDownloadUrl - job not found:', jobError);
			throw new Error('Export job not found');
		}

		// Verify the job belongs to this user and is an export job
		if (job.created_by !== userData.user.id) {
			throw new Error('Export job not found');
		}

		if (job.job_name !== 'data-export') {
			throw new Error('Not an export job');
		}

		// Check if job has completed and has a file path
		// Handle JSON string result (API returns stringified JSON) and nested formats
		let result = job.result as
			{ file_path?: string; result?: { file_path?: string } } | string | null;

		// Parse if it's a JSON string
		if (typeof result === 'string') {
			try {
				result = JSON.parse(result);
			} catch {
				result = null;
			}
		}

		const parsedResult = result as { file_path?: string; result?: { file_path?: string } } | null;
		const filePath = parsedResult?.file_path || parsedResult?.result?.file_path;

		if (job.status !== 'completed' || !filePath) {
			console.error('[ServiceAdapter] getExportDownloadUrl - job not ready:', {
				status: job.status,
				hasResult: !!parsedResult,
				filePath
			});
			throw new Error('Export file not ready');
		}

		console.log('[ServiceAdapter] getExportDownloadUrl - generating download URL for:', filePath);

		// Use signed URL for temp-files bucket (requires authentication via RLS)
		const { data, error } = await fluxbase.storage
			.from('temp-files')
			.createSignedUrl(filePath, { expiresIn: 3600 });

		if (error || !data?.signedUrl) {
			console.error(
				'[ServiceAdapter] getExportDownloadUrl - failed to generate signed URL:',
				error
			);
			throw new Error(`Failed to generate download URL: ${error?.message || 'Unknown error'}`);
		}

		console.log('[ServiceAdapter] getExportDownloadUrl - download URL generated successfully');
		return { downloadUrl: data.signedUrl };
	}

	/**
	 * Jobs Operations - Direct SDK Access
	 */
	async getJobs(options?: { limit?: number; offset?: number; type?: string }) {
		const { fluxbase } = await import('$lib/fluxbase');

		try {
			// Use Fluxbase Jobs API to list jobs
			const { data: jobs, error } = await fluxbase.jobs.list({
				namespace: 'wayli',
				limit: options?.limit || 50,
				offset: options?.offset || 0
			});

			if (error) {
				console.error('[ServiceAdapter] getJobs failed:', error);
				throw new Error(error.message || 'Failed to fetch jobs');
			}

			// Filter by type if provided (client-side filtering)
			// Handle both array response and paginated object response { jobs: [...] }
			let filteredJobs: any[] = Array.isArray(jobs) ? jobs : (jobs as any)?.jobs || [];
			if (options?.type) {
				filteredJobs = filteredJobs.filter((job) => job.job_name === options.type);
			}

			return filteredJobs;
		} catch (error) {
			console.error('[ServiceAdapter] getJobs error:', error);
			throw error;
		}
	}

	async createJob(job: Record<string, unknown>) {
		const { fluxbase } = await import('$lib/fluxbase');

		try {
			// Validate required fields
			if (!job.type) {
				throw new Error('Job type is required');
			}

			// Use Fluxbase Jobs API to submit job
			const { data: newJob, error } = await fluxbase.jobs.submit(
				job.type as string,
				job.data || {},
				{
					namespace: 'wayli',
					priority: (job.priority as number) || 5
				}
			);

			if (error) {
				console.error('[ServiceAdapter] createJob failed:', error);
				throw new Error(error.message || 'Failed to create job');
			}

			return newJob;
		} catch (error) {
			console.error('[ServiceAdapter] createJob error:', error);
			throw error;
		}
	}

	async getJobProgress(jobId: string) {
		const { fluxbase } = await import('$lib/fluxbase');

		try {
			// Use Fluxbase Jobs API to get job status
			const { data: job, error } = await fluxbase.jobs.get(jobId);

			if (error) {
				console.error('[ServiceAdapter] getJobProgress failed:', error);
				throw new Error('Job not found');
			}

			if (!job) {
				throw new Error('Job not found');
			}

			// Return job with progress information
			return {
				id: job.id,
				status: job.status,
				progress: job.progress_percent || 0,
				progress_message: job.progress_message,
				result: job.result,
				error: job.error,
				created_at: job.created_at,
				updated_at: (job as Record<string, any>).updated_at,
				completed_at: job.completed_at
			};
		} catch (error) {
			console.error('[ServiceAdapter] getJobProgress error:', error);
			throw error;
		}
	}

	async cancelJob(jobId: string) {
		const { fluxbase } = await import('$lib/fluxbase');

		try {
			// First, get the job to check its type for business logic
			const { data: job, error: fetchError } = await fluxbase.jobs.get(jobId);

			if (fetchError || !job) {
				throw new Error('Job not found');
			}

			// Use Fluxbase Jobs API to cancel the job
			const { error: cancelError } = await fluxbase.jobs.cancel(jobId);

			if (cancelError) {
				console.error('[ServiceAdapter] cancelJob failed:', cancelError);
				throw new Error(cancelError.message || 'Failed to cancel job');
			}

			// Business logic: If this was an import job, auto-create reverse geocoding job
			if (job.job_name === 'data_import') {
				try {
					await this.createJob({
						type: 'reverse_geocoding',
						data: {
							auto_created: true,
							triggered_by: 'import_cancellation',
							original_job_id: jobId
						}
					});
				} catch (error) {
					console.warn('[ServiceAdapter] Failed to auto-create reverse geocoding job:', error);
					// Don't fail the cancellation if reverse geocoding job creation fails
				}
			}

			return { message: 'Job cancelled successfully', jobId };
		} catch (error) {
			console.error('[ServiceAdapter] cancelJob error:', error);
			throw error;
		}
	}

	async getJobStream() {
		// SSE requires raw Response object, so we use fetch directly
		const { fluxbase } = await import('$lib/fluxbase');
		const { data, error } = await fluxbase.functions.invoke('jobs-stream', {
			method: 'GET'
		});

		if (error) {
			throw new Error(error.message || 'Failed to get job stream');
		}

		return data;
	}

	/**
	 * POI Visits Operations - Direct SDK Access
	 */
	async detectPOIVisits(options: {
		startDate: string;
		endDate: string;
		radius?: number;
		minDuration?: number;
		minInterval?: number;
	}) {
		const { fluxbase } = await import('$lib/fluxbase');

		// Get user ID
		const { data: userData } = await fluxbase.auth.getUser();
		if (!userData || !userData.user) {
			throw new Error('User not authenticated');
		}

		// POI detection logic would be implemented here
		// For now, create a job for POI detection
		return this.createJob({
			type: 'poi_detection',
			data: {
				start_date: options.startDate,
				end_date: options.endDate,
				radius: options.radius || 300,
				min_duration: options.minDuration || 3600,
				min_interval: options.minInterval || 3600
			}
		});
	}

	async getPOIVisits() {
		const { fluxbase } = await import('$lib/fluxbase');

		// Get user ID
		const { data: userData } = await fluxbase.auth.getUser();
		if (!userData || !userData.user) {
			throw new Error('User not authenticated');
		}

		// Query POI visits from database
		const { data: poiVisits, error } = await fluxbase
			.from<Record<string, any>>('poi_visits')
			.select('*')
			.eq('user_id', userData.user.id)
			.order('visited_at', { ascending: false });

		if (error) {
			throw new Error(error.message || 'Failed to fetch POI visits');
		}

		return poiVisits || [];
	}

	/**
	 * Statistics Operations
	 * Note: getGeocodingStats method removed - now using client-side processing
	 */

	/**
	 * Public Settings Access (for authenticated users)
	 */

	/**
	 * Check if AI features are enabled (accessible to all authenticated users)
	 * Uses the Fluxbase custom settings API to read the public setting
	 * Returns true only if AI is enabled AND a provider is configured
	 */
	async isAIEnabled(): Promise<boolean> {
		const { fluxbase } = await import('$lib/fluxbase');

		try {
			// Batch read instead of per-key getSetting (which 404s when the key
			// isn't set yet). getSettings returns {} for missing keys.
			const settings = await fluxbase.admin.settings.app.getSettings(['app.ai.enabled']);
			const aiEnabled = Boolean((settings as any)?.['app.ai.enabled'] ?? false);
			if (!aiEnabled) {
				return false;
			}

			// Also check if a provider is configured
			const { data: providers } = await fluxbase.admin.ai.listProviders();
			return (providers?.length ?? 0) > 0;
		} catch {
			// Default to false if setting doesn't exist or isn't accessible
			return false;
		}
	}

	/**
	 * Admin Operations - Direct SDK Access
	 */

	/**
	 * Get all settings using Fluxbase SDK's AppSettingsManager directly
	 */
	async getAllSettings(): Promise<AdminSettingsResponse> {
		const { fluxbase } = await import('$lib/fluxbase');

		// Get app settings via SDK
		const appSettings = await fluxbase.admin.settings.app.get();

		// Get custom Wayli settings via the namespace prefix fetch — one request
		// that returns every visible `wayli.*` key server-side (RLS- and
		// tenant-filtered) instead of listSettings() returning ALL custom rows
		// and filtering client-side. Requires Fluxbase SDK ≥ 2026.8.3. Guarded:
		// a failure here must not fail the whole settings load.
		let wayliSettings: any = {};
		try {
			wayliSettings = await fluxbase.admin.settings.app.getSettings([], {
				prefix: 'wayli.'
			});
		} catch {
			// Prefix batch read unavailable — leave custom settings empty
		}

		// Get AI providers from FluxbaseAdmin SDK first
		let providers: any[] = [];
		let defaultProvider: any | undefined;
		try {
			const { data: providerList } = await fluxbase.admin.ai.listProviders();
			if (providerList) {
				providers = providerList;
				defaultProvider = providers.find((p) => p.is_default);
			}
		} catch {
			// AI providers not configured yet
		}

		// Get AI settings — batch both app.ai.* keys in one request instead of
		// two individual system.get calls that 404 when the keys aren't set yet.
		let aiEnabled = false;
		let allowUserOverride = false;
		try {
			const aiSettings = await fluxbase.admin.settings.app.getSettings([
				'app.ai.enabled',
				'app.ai.allow_user_provider_override'
			]);
			aiEnabled = Boolean((aiSettings as any)?.['app.ai.enabled'] ?? false);
			allowUserOverride = Boolean(
				(aiSettings as any)?.['app.ai.allow_user_provider_override'] ?? false
			);
		} catch {
			// Settings don't exist yet - use defaults
		}

		// If there are enabled providers but AI is not explicitly enabled,
		// consider AI enabled (providers configured via Fluxbase/env take precedence)
		if (!aiEnabled && providers.some((p) => p.enabled)) {
			aiEnabled = true;
		}

		// Get Email settings using the new SDK email settings manager; fall
		// back to the email block from the bulk app settings on older servers.
		let emailSettings: any;
		try {
			emailSettings = await fluxbase.admin.settings.email.get();
		} catch {
			emailSettings = (appSettings as any)?.email ?? {};
		}

		// Build settings with AI and Email from SDK data
		const appSettingsWithAll = {
			...appSettings,
			email: emailSettings,
			ai: {
				enabled: aiEnabled,
				allow_user_provider_override: allowUserOverride,
				default_provider: defaultProvider,
				providers: providers
			}
		};

		// Get system secrets metadata via listSecretSettings (batch — no per-key
		// 404 when a secret isn't set yet).
		const secretsMetadata: any = {};
		try {
			const allSecrets = await fluxbase.admin.settings.app.listSecretSettings();
			const pexelsMeta = (allSecrets as any[])?.find((s) => s.key === 'pexels_api_key');
			if (pexelsMeta) {
				secretsMetadata.pexels_api_key = pexelsMeta;
			}
		} catch {
			// Secret listing not available
		}

		return {
			app: appSettingsWithAll,
			custom: wayliSettings,
			secrets: secretsMetadata
		};
	}

	/**
	 * Update app setting using AppSettingsManager methods directly
	 */
	async updateAppSetting(action: string, params?: any) {
		const { fluxbase } = await import('$lib/fluxbase');
		const settings = fluxbase.admin.settings.app;

		switch (action) {
			case 'updateEmailSettings':
				return await fluxbase.admin.settings.email.update(params);
			case 'enableSignup':
				return await settings.enableSignup();
			case 'disableSignup':
				return await settings.disableSignup();
			case 'setEmailVerificationRequired':
				return await settings.setEmailVerificationRequired(params.required);
			case 'setPasswordMinLength':
				return await settings.setPasswordMinLength(params.length);
			case 'setPasswordComplexity':
				return await settings.setPasswordComplexity(params);
			case 'setSessionSettings':
				return await settings.setSessionSettings(params.timeoutMinutes, params.maxSessionsPerUser);
			case 'setFeature':
				return await settings.setFeature(params.feature, params.enabled);
			case 'setRateLimiting':
				return await settings.setRateLimiting(params.enabled);
			case 'setAIConfig':
				return await this.updateAIConfig(params);
			default:
				throw new Error(`Unknown action: ${action}`);
		}
	}

	/**
	 * Update AI config using FluxbaseAdmin SDK
	 */
	async updateAIConfig(params: {
		enabled: boolean;
		allow_user_provider_override?: boolean;
		provider?: {
			name: string;
			display_name: string;
			provider_type: string;
			is_default?: boolean;
			config: {
				api_key?: string;
				model?: string;
				api_endpoint?: string;
				temperature?: number;
			};
		};
	}) {
		const { fluxbase } = await import('$lib/fluxbase');

		// Update AI enabled feature flag using app.setSetting
		await fluxbase.admin.settings.app.setSetting('app.ai.enabled', params.enabled, {
			description: 'Enable or disable AI chatbot functionality',
			value_type: 'boolean'
		});

		// Update user override permission
		if (params.allow_user_provider_override !== undefined) {
			await fluxbase.admin.settings.app.setSetting(
				'app.ai.allow_user_provider_override',
				params.allow_user_provider_override,
				{
					description: 'Allow users to configure their own AI provider',
					value_type: 'boolean'
				}
			);
		}

		// Create or update provider if specified
		if (params.provider) {
			const { data: existingProviders } = await fluxbase.admin.ai.listProviders();
			const existing = existingProviders?.find((p: any) => p.name === params.provider!.name);

			if (existing) {
				// Update existing provider. The response limit is the assistant's
				// to set (its definition says 8192), so a max_tokens value an
				// earlier Wayli version stored here is removed: an empty value
				// unsets a key.
				await fluxbase.admin.ai.updateProvider(existing.id, {
					display_name: params.provider.display_name,
					provider_type: params.provider.provider_type,
					is_default: params.provider.is_default ?? false,
					config: { ...params.provider.config, max_tokens: '' }
				} as any);
			} else {
				// Create new provider
				await fluxbase.admin.ai.createProvider({
					name: params.provider.name,
					display_name: params.provider.display_name,
					provider_type: params.provider.provider_type,
					is_default: params.provider.is_default ?? true,
					config: params.provider.config,
					enabled: true
				} as any);
			}
		}

		return { updated: true };
	}

	/**
	 * Update custom Wayli setting using the SDK's setSetting method
	 */
	async updateCustomSetting(key: string, value: any, description?: string) {
		const { fluxbase } = await import('$lib/fluxbase');

		if (!key.startsWith('wayli.')) {
			throw new Error('Custom setting keys must start with "wayli."');
		}

		// Use the SDK's setSetting method for custom settings
		await fluxbase.admin.settings.app.setSetting(key, value, {
			description: description || `Wayli setting: ${key}`,
			is_public: false,
			is_secret: key.includes('api_key') || key.includes('secret'),
			value_type:
				typeof value === 'object' ? 'json' : (typeof value as 'string' | 'number' | 'boolean')
		});

		return { updated: key };
	}

	async getAdminWorkers() {
		const { fluxbase } = await import('$lib/fluxbase');

		// Get user ID and verify admin role
		const { data: userData } = await fluxbase.auth.getUser();
		if (!userData || !userData.user) {
			throw new Error('User not authenticated');
		}

		// Check if user is admin
		const { data: profile } = await fluxbase
			.from<Record<string, any>>('user_profiles')
			.select('role')
			.eq('id', userData.user.id)
			.single();

		if (profile?.role !== 'admin') {
			throw new Error('Unauthorized: Admin access required');
		}

		// Fetch all workers (RLS policy will enforce admin access)
		const { data: workers, error } = await fluxbase
			.from<Record<string, any>>('workers')
			.select('*')
			.order('created_at', { ascending: false });

		if (error) {
			throw new Error(error.message || 'Failed to fetch workers');
		}

		return workers || [];
	}

	async manageWorkers(action: Record<string, unknown>) {
		const { fluxbase } = await import('$lib/fluxbase');

		// Get user ID and verify admin role
		const { data: userData } = await fluxbase.auth.getUser();
		if (!userData || !userData.user) {
			throw new Error('User not authenticated');
		}

		// Check if user is admin
		const { data: profile } = await fluxbase
			.from<Record<string, any>>('user_profiles')
			.select('role')
			.eq('id', userData.user.id)
			.single();

		if (profile?.role !== 'admin') {
			throw new Error('Unauthorized: Admin access required');
		}

		// Handle different worker actions
		const actionType = action.action as string;

		switch (actionType) {
			case 'create': {
				const { data: newWorker, error } = await fluxbase
					.from<Record<string, any>>('workers')
					.insert({
						name: action.name,
						type: action.type || 'general',
						status: 'active',
						metadata: action.metadata || {}
					})
					.select()
					.single();

				if (error) {
					throw new Error(error.message || 'Failed to create worker');
				}

				return newWorker;
			}

			case 'update': {
				const { data: updatedWorker, error } = await fluxbase
					.from<Record<string, any>>('workers')
					.update({
						name: action.name,
						type: action.type,
						status: action.status,
						metadata: action.metadata,
						updated_at: new Date().toISOString()
					})
					.eq('id', action.id)
					.select()
					.single();

				if (error) {
					throw new Error(error.message || 'Failed to update worker');
				}

				return updatedWorker;
			}

			case 'delete': {
				const { error } = await fluxbase
					.from<Record<string, any>>('workers')
					.delete()
					.eq('id', action.id);

				if (error) {
					throw new Error(error.message || 'Failed to delete worker');
				}

				return { message: 'Worker deleted successfully' };
			}

			default:
				throw new Error(`Unknown action: ${actionType}`);
		}
	}

	async getAdminUsers(options?: { page?: number; limit?: number; search?: string }) {
		const { fluxbase } = await import('$lib/fluxbase');

		// Get user ID and verify admin role — fast client-side gate; the
		// admin-users function re-checks server-side against the service client.
		const { data: userData } = await fluxbase.auth.getUser();
		if (!userData || !userData.user) {
			throw new Error('User not authenticated');
		}

		const { data: profile } = await fluxbase
			.from<Record<string, any>>('user_profiles')
			.select('role')
			.eq('id', userData.user.id)
			.single();

		if (profile?.role !== 'admin') {
			throw new Error('Unauthorized: Admin access required');
		}

		const page = options?.page || 1;
		const limit = options?.limit || 50;

		// Emails live in auth.users, which only the service role can read —
		// listing/searching goes through the admin-users edge function
		// (fluxbase/functions/admin-users.ts), which merges auth users with
		// their user_profiles rows and searches both email and names.
		const { data, error } = await fluxbase.functions.invoke('admin-users', {
			method: 'POST',
			body: { action: 'listUsers', page, limit, search: options?.search || undefined },
			namespace: 'wayli'
		});
		if (error) {
			throw new Error((error as Error)?.message || 'Failed to fetch users');
		}

		const body = (data ?? {}) as {
			error?: string;
			users?: Array<Record<string, any>>;
			pagination?: {
				page: number;
				limit: number;
				total: number;
				totalPages: number;
				hasNext: boolean;
				hasPrev: boolean;
			};
		};
		if (body.error) {
			throw new Error(body.error);
		}

		const users = body.users ?? [];
		const total = body.pagination?.total ?? users.length;
		const totalPages = Math.ceil(total / limit);

		return {
			users,
			total,
			page,
			limit,
			pagination: body.pagination ?? {
				page,
				limit,
				total,
				totalPages,
				hasNext: page < totalPages,
				hasPrev: page > 1
			}
		};
	}

	/**
	 * Trip Exclusions Operations - Direct SDK Access
	 */
	async getTripExclusions() {
		const { fluxbase } = await import('$lib/fluxbase');

		// Get user ID
		const { data: userData } = await fluxbase.auth.getUser();
		if (!userData || !userData.user) {
			throw new Error('User not authenticated');
		}

		// Get user preferences
		const { data: userPreferences, error } = await fluxbase
			.from<Record<string, any>>('user_preferences')
			.select('trip_exclusions')
			.eq('id', userData.user.id)
			.maybeSingle();

		if (error) {
			// Return empty array if preferences not found
			return { exclusions: [] };
		}

		return { exclusions: userPreferences?.trip_exclusions || [] };
	}

	async createTripExclusion(exclusion: Record<string, unknown>) {
		const { fluxbase } = await import('$lib/fluxbase');

		// Get user ID
		const { data: userData } = await fluxbase.auth.getUser();
		if (!userData || !userData.user) {
			throw new Error('User not authenticated');
		}

		if (!exclusion.name || !exclusion.location) {
			throw new Error('Name and location are required');
		}

		// Get current exclusions
		const { data: userPreferences } = await fluxbase
			.from<Record<string, any>>('user_preferences')
			.select('trip_exclusions')
			.eq('id', userData.user.id)
			.maybeSingle();

		const currentExclusions = userPreferences?.trip_exclusions || [];
		const newExclusion = {
			id: crypto.randomUUID(),
			name: exclusion.name,
			location: exclusion.location,
			created_at: new Date().toISOString()
		};

		const updatedExclusions = [...currentExclusions, newExclusion];

		// Upsert user preferences with new exclusions
		const { error: upsertError } = await fluxbase
			.from<Record<string, any>>('user_preferences')
			.upsert(
				{
					id: userData.user.id,
					trip_exclusions: updatedExclusions,
					updated_at: new Date().toISOString()
				},
				{
					onConflict: 'id'
				}
			);

		if (upsertError) {
			throw new Error(upsertError.message || 'Failed to save exclusion');
		}

		return { exclusion: newExclusion };
	}

	async updateTripExclusion(exclusion: Record<string, unknown>) {
		const { fluxbase } = await import('$lib/fluxbase');

		// Get user ID
		const { data: userData } = await fluxbase.auth.getUser();
		if (!userData || !userData.user) {
			throw new Error('User not authenticated');
		}

		if (!exclusion.id || !exclusion.name || !exclusion.location) {
			throw new Error('ID, name and location are required');
		}

		// Get current exclusions
		const { data: userPreferences } = await fluxbase
			.from<Record<string, any>>('user_preferences')
			.select('trip_exclusions')
			.eq('id', userData.user.id)
			.maybeSingle();

		const currentExclusions = userPreferences?.trip_exclusions || [];
		const updatedExclusions = currentExclusions.map((ex: any) =>
			ex.id === exclusion.id
				? {
						...ex,
						name: exclusion.name,
						location: exclusion.location,
						updated_at: new Date().toISOString()
					}
				: ex
		);

		// Update user preferences
		const { error: upsertError } = await fluxbase
			.from<Record<string, any>>('user_preferences')
			.upsert(
				{
					id: userData.user.id,
					trip_exclusions: updatedExclusions,
					updated_at: new Date().toISOString()
				},
				{
					onConflict: 'id'
				}
			);

		if (upsertError) {
			throw new Error(upsertError.message || 'Failed to update exclusion');
		}

		return { exclusion: updatedExclusions.find((e: any) => e.id === exclusion.id) };
	}

	async deleteTripExclusion(exclusionId: string) {
		const { fluxbase } = await import('$lib/fluxbase');

		// Get user ID
		const { data: userData } = await fluxbase.auth.getUser();
		if (!userData || !userData.user) {
			throw new Error('User not authenticated');
		}

		if (!exclusionId) {
			throw new Error('Exclusion ID is required');
		}

		// Get current exclusions
		const { data: userPreferences } = await fluxbase
			.from<Record<string, any>>('user_preferences')
			.select('trip_exclusions')
			.eq('id', userData.user.id)
			.maybeSingle();

		const currentExclusions = userPreferences?.trip_exclusions || [];
		const updatedExclusions = currentExclusions.filter((ex: any) => ex.id !== exclusionId);

		// Update user preferences
		const { error: upsertError } = await fluxbase
			.from<Record<string, any>>('user_preferences')
			.upsert(
				{
					id: userData.user.id,
					trip_exclusions: updatedExclusions,
					updated_at: new Date().toISOString()
				},
				{
					onConflict: 'id'
				}
			);

		if (upsertError) {
			throw new Error(upsertError.message || 'Failed to delete exclusion');
		}

		return { message: 'Exclusion deleted successfully' };
	}

	// ==========================================
	// System Secret Management (Admin only)
	// ==========================================

	/**
	 * Set a system-level encrypted secret
	 */
	async setSystemSecret(key: string, value: string, description?: string) {
		const { fluxbase } = await import('$lib/fluxbase');

		await fluxbase.admin.settings.app.setSecretSetting(key, value, {
			description: description || `System secret: ${key}`
		});

		return { updated: key };
	}

	/**
	 * Get metadata for a system secret (value is never returned)
	 */
	async getSystemSecretMetadata(key: string) {
		const { fluxbase } = await import('$lib/fluxbase');

		try {
			const metadata = await fluxbase.admin.settings.app.getSecretSetting(key);
			return metadata || null;
		} catch {
			return null;
		}
	}

	/**
	 * Delete a system secret
	 */
	async deleteSystemSecret(key: string) {
		const { fluxbase } = await import('$lib/fluxbase');

		await fluxbase.admin.settings.app.deleteSecretSetting(key);
		return { deleted: key };
	}
}

// Add a type for the image suggestion result
interface SuggestedImageResult {
	suggested_trip_id: string;
	success: boolean;
	image_url?: string;
	attribution?: unknown;
	analysis?: unknown;
	error?: string;
}

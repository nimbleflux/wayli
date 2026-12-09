<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { watchMapTheme, createBasemapLayer } from '$lib/utils/map-theme';
	import { MAP_COLORS } from '$lib/utils/colors';
	import { feature } from 'topojson-client';
	import type { Topology } from 'topojson-specification';

	type Props = {
		visitedCountries: string[];
		countryStats?: Record<string, { trips: number; cities: number }>;
		class?: string;
	};

	let { visitedCountries, countryStats = {}, class: className = 'h-80' }: Props = $props();

	let mapContainer: HTMLDivElement;
	let map: any = null;
	let L: any = null;
	let cleanupThemeWatcher: (() => void) | null = $state(null);

	// world-atlas uses ISO 3166-1 numeric codes as feature IDs
	// Map ISO2 alpha codes → numeric codes
	const ISO2_TO_NUMERIC: Record<string, string> = {
		AD: '020',
		AE: '784',
		AF: '004',
		AG: '028',
		AL: '008',
		AM: '051',
		AO: '024',
		AR: '032',
		AT: '040',
		AU: '036',
		AZ: '031',
		BA: '070',
		BB: '052',
		BD: '050',
		BE: '056',
		BF: '854',
		BG: '100',
		BH: '048',
		BI: '108',
		BJ: '204',
		BN: '096',
		BO: '068',
		BR: '076',
		BS: '044',
		BT: '064',
		BW: '072',
		BY: '112',
		BZ: '084',
		CA: '124',
		CD: '180',
		CF: '140',
		CG: '178',
		CH: '756',
		CI: '384',
		CL: '152',
		CM: '120',
		CN: '156',
		CO: '170',
		CR: '188',
		CU: '192',
		CY: '196',
		CZ: '203',
		DE: '276',
		DJ: '262',
		DK: '208',
		DO: '214',
		DZ: '012',
		EC: '218',
		EE: '233',
		EG: '818',
		ER: '232',
		ES: '724',
		ET: '231',
		FI: '246',
		FJ: '242',
		FR: '250',
		GA: '266',
		GB: '826',
		GE: '268',
		GH: '288',
		GM: '270',
		GN: '324',
		GQ: '226',
		GR: '300',
		GT: '320',
		GW: '624',
		GY: '328',
		HK: '344',
		HN: '340',
		HR: '191',
		HT: '332',
		HU: '348',
		ID: '360',
		IE: '372',
		IL: '376',
		IN: '356',
		IQ: '368',
		IR: '364',
		IS: '352',
		IT: '380',
		JM: '388',
		JO: '400',
		JP: '392',
		KE: '404',
		KG: '417',
		KH: '116',
		KP: '408',
		KR: '410',
		KW: '414',
		KZ: '398',
		LA: '418',
		LB: '422',
		LK: '144',
		LR: '430',
		LS: '426',
		LT: '440',
		LU: '442',
		LV: '428',
		LY: '434',
		MA: '504',
		MD: '498',
		ME: '499',
		MG: '450',
		MK: '807',
		ML: '466',
		MM: '104',
		MN: '496',
		MR: '478',
		MT: '470',
		MV: '462',
		MW: '454',
		MX: '484',
		MY: '458',
		MZ: '508',
		NA: '516',
		NE: '562',
		NG: '566',
		NI: '558',
		NL: '528',
		NO: '578',
		NP: '524',
		NZ: '554',
		OM: '512',
		PA: '591',
		PE: '604',
		PG: '598',
		PH: '608',
		PK: '586',
		PL: '616',
		PR: '630',
		PT: '620',
		PY: '600',
		QA: '634',
		RO: '642',
		RS: '688',
		RU: '643',
		RW: '646',
		SA: '682',
		SB: '090',
		SD: '729',
		SE: '752',
		SG: '702',
		SI: '705',
		SK: '703',
		SL: '694',
		SN: '686',
		SO: '706',
		SR: '740',
		SV: '222',
		SY: '760',
		SZ: '748',
		TD: '148',
		TG: '768',
		TH: '764',
		TJ: '762',
		TL: '626',
		TM: '795',
		TN: '788',
		TR: '792',
		TT: '780',
		TW: '158',
		TZ: '834',
		UA: '804',
		UG: '800',
		US: '840',
		UY: '858',
		UZ: '860',
		VE: '862',
		VN: '704',
		YE: '887',
		ZA: '710',
		ZM: '894',
		ZW: '716'
	};

	const visitedNumeric = $derived(
		new Set(visitedCountries.map((c) => ISO2_TO_NUMERIC[c.toUpperCase()]).filter(Boolean))
	);

	onMount(async () => {
		L = await import('leaflet');

		map = L.map(mapContainer, {
			scrollWheelZoom: true,
			zoomControl: false,
			worldCopyJump: false
		});

		// Same basemap as every other map (OpenFreeMap vector style). The
		// basemap renders coastlines/borders cleanly; the visited-countries
		// GeoJSON overlay draws on top.
		cleanupThemeWatcher = watchMapTheme(map, createBasemapLayer);

		try {
			// The outlines ship with the app, in a chunk of their own that loads
			// here: no third-party request, and the map works offline.
			const { default: outlines } = await import('world-atlas/countries-110m.json');
			const topoData = outlines as unknown as Topology;

			// Overlay ONLY visited countries on top of the tile basemap.
			// No land-mass polygon, no per-country fills — the tiles provide
			// the geographic detail. Only visited countries get a colored
			// overlay so the user can see where they've been.
			const geojson = feature(topoData, topoData.objects.countries as any);
			L.geoJSON(geojson as any, {
				style: (f: any) => {
					const numId = String(f.id || '').padStart(3, '0');
					const isVisited = visitedNumeric.has(numId);
					if (isVisited) {
						return {
							fillColor: MAP_COLORS.visitedCountry,
							weight: 0,
							opacity: 0,
							color: MAP_COLORS.border,
							fillOpacity: 0.5
						};
					}
					// Unvisited: render nothing — the merged land layer already
					// provides the gray tint. (fill/stroke false.)
					return { fill: false, stroke: false };
				},
				onEachFeature: (f: any, layer: any) => {
					const numId = String(f.id || '').padStart(3, '0');
					const name = f.properties?.name || 'Unknown';
					const isVisited = visitedNumeric.has(numId);
					if (isVisited) {
						layer.bindTooltip(
							`${name}<br><span style="font-size:11px;color:${MAP_COLORS.visitedCountry}">Visited</span>`,
							{ sticky: true }
						);
					}
				}
			}).addTo(map);
		} catch (err) {
			console.error('Failed to load world map data:', err);
		}

		map.setView([20, 0], 2);
		setTimeout(() => map?.invalidateSize(), 200);
	});

	onDestroy(() => {
		cleanupThemeWatcher?.();
		map?.remove();
	});
</script>

<div bind:this={mapContainer} class="relative z-0 rounded-lg {className}"></div>

<style>
	/* Let the tile layer provide the background color. */
</style>

// Shared client-side state management using Svelte's $state() syntax

// Single state object with all properties
export const state = $state({
	// Theme state
	theme: 'light' as 'light' | 'dark',

	// Navigation state
	isSidebarOpen: true,

	// User preferences
	showUserMenu: false,

	// Filter states for different pages
	filtersStartDate: null as Date | null,
	filtersEndDate: null as Date | null,
	filtersIsDatePickerOpen: false,

	// Map state
	mapInitialZoom: null as number | null,
	mapInitialCenter: null as { lat: number; lng: number } | null
});

// Theme management functions
export function setTheme(newTheme: 'light' | 'dark') {
	state.theme = newTheme;

		// Apply theme to document
		if (typeof document !== 'undefined') {
			if (newTheme === 'dark') {
				document.documentElement.classList.add('dark');
			} else {
				document.documentElement.classList.remove('dark');
			}

			// The browser UI (address bar on mobile) follows through theme-color,
			// as it does before first paint in app.html.
			document
				.querySelector('meta[name="theme-color"]')
				?.setAttribute('content', newTheme === 'dark' ? '#0b1120' : '#233869');

			// Store in localStorage for persistence
			localStorage.setItem('theme', newTheme);
		}
}

export function initializeTheme() {
	if (typeof document === 'undefined') return;
	// The `.dark` class is applied before first paint by the inline script in
	// app.html (so there's no FOUC). Here we just mirror it into the reactive
	// store so the toggle UI stays in sync.
	state.theme = document.documentElement.classList.contains('dark') ? 'dark' : 'light';
}

// Navigation functions
export function toggleSidebar() {
	state.isSidebarOpen = !state.isSidebarOpen;
}

export function closeSidebar() {
	state.isSidebarOpen = false;
}

export function openSidebar() {
	state.isSidebarOpen = true;
}

export function setDateRange(startDate: Date | null, endDate: Date | null) {
	state.filtersStartDate = startDate;
	state.filtersEndDate = endDate;
}

export function setStartDate(startDate: Date | null) {
	state.filtersStartDate = startDate;
}

export function setEndDate(endDate: Date | null) {
	state.filtersEndDate = endDate;
}

export function clearFilters() {
	state.filtersStartDate = null;
	state.filtersEndDate = null;
}

export function toggleDatePicker() {
	state.filtersIsDatePickerOpen = !state.filtersIsDatePickerOpen;
}

export function closeDatePicker() {
	state.filtersIsDatePickerOpen = false;
}

// Map state functions
export function setMapInitialState(zoom: number, center: { lat: number; lng: number }) {
	state.mapInitialZoom = zoom;
	state.mapInitialCenter = center;
}

export function clearMapInitialState() {
	state.mapInitialZoom = null;
	state.mapInitialCenter = null;
}

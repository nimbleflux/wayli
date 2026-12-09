// An address in a message: a Markdown link or a bare URL.
const ADDRESS = /https?:\/\/[^\s<>"'`()[\]]+/g;
const IMAGE = /!\[[^\]]*\]\([^)]*\)/g;

/**
 * The sites a message links to: the first link to each host, in order of
 * appearance. Only http(s) counts: relative links, other schemes and images
 * are not sources.
 */
export function linkedSites(markdown: string): { url: string; host: string }[] {
	const sites: { url: string; host: string }[] = [];
	const hosts = new Set<string>();
	for (const match of markdown.replace(IMAGE, '').matchAll(ADDRESS)) {
		const url = match[0].replace(/[.,;:!?]+$/, '');
		let host: string;
		try {
			host = new URL(url).hostname.replace(/^www\./, '');
		} catch {
			continue;
		}
		if (hosts.has(host)) continue;
		hosts.add(host);
		sites.push({ url, host });
	}
	return sites;
}

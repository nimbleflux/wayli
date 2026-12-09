import { describe, it, expect } from 'vitest';
import { htmlExcerpt } from './excerpt';

function text(html: string): string {
	const host = document.createElement('div');
	host.innerHTML = html;
	return host.textContent ?? '';
}

describe('htmlExcerpt', () => {
	it('keeps text that fits as it was', () => {
		const html = '<p>Hello <strong>world</strong>.</p>\n<p>Second block.</p>';
		expect(htmlExcerpt(html, 200)).toEqual({ html, truncated: false });
	});

	it('cuts after a sentence', () => {
		const sentences = Array.from({ length: 10 }, (_, i) => `Sentence number ${i + 1} goes here. `);
		const result = htmlExcerpt(`<p>${sentences.join('')}</p>`, 100);
		expect(text(result.html)).toBe(sentences.slice(0, 3).join('').trimEnd());
		expect(result.truncated).toBe(true);
	});

	it('does not take "3.5" for the end of a sentence', () => {
		const result = htmlExcerpt(
			'<p>It is 3.5 km to the station and then some more words follow here</p>',
			30
		);
		expect(text(result.html)).toBe('It is 3.5 km to the station');
	});

	it('cuts after a word', () => {
		const result = htmlExcerpt(`<p>${'abcdefghij '.repeat(30)}</p>`, 100);
		const words = text(result.html).split(' ');
		expect(words).toHaveLength(9);
		expect(words.every((word) => word === 'abcdefghij')).toBe(true);
	});

	it('leaves out a word that does not fit instead of shortening it', () => {
		const result = htmlExcerpt('<ul><li>first item here</li><li>second item</li></ul>', 20);
		expect(result.html).toBe('<ul><li>first item here</li></ul>');
	});

	it('cuts inside text that has no spaces', () => {
		// Each of these characters is as wide as two, so ten of them fit.
		const line = '今日は東京都内を歩いて東京タワーへ行った';
		const result = htmlExcerpt(`<p>${line}</p>`, 20);
		expect(result.html).toBe(`<p>${Array.from(line).slice(0, 10).join('')}</p>`);
		expect(htmlExcerpt(`<p>${'x'.repeat(300)}</p>`, 50).html).toBe(`<p>${'x'.repeat(50)}</p>`);
	});

	it('never cuts a character in two', () => {
		const result = htmlExcerpt(`<p>${'𝐀'.repeat(7)}</p>`, 3);
		expect(result.html).toBe(`<p>${'𝐀'.repeat(3)}</p>`);
	});

	it('unwraps links and keeps their text', () => {
		const result = htmlExcerpt(
			'<p>Read <a href="https://example.com/a">the guide</a> now</p>',
			100
		);
		expect(result.html).toBe('<p>Read the guide now</p>');
	});

	it('leaves nothing open', () => {
		const result = htmlExcerpt(`<p>Intro <strong>${'bold '.repeat(30)}</strong> tail</p>`, 30);
		expect(result.html).toBe('<p>Intro <strong>bold bold bold bold</strong></p>');
	});

	it('drops the blocks after the cut, inside lists too', () => {
		const result = htmlExcerpt(
			`<p>${'x'.repeat(60)}</p><p>second block</p><ul><li>item</li></ul>`,
			50
		);
		expect(result.html).toBe(`<p>${'x'.repeat(50)}</p>`);
		expect(
			htmlExcerpt('<blockquote><p>quoted text here and more words</p></blockquote><p>after</p>', 12)
				.html
		).toBe('<blockquote><p>quoted text</p></blockquote>');
	});

	it('drops media and reports that something was left out', () => {
		expect(
			htmlExcerpt(
				'<p>Short</p><p><img src="x" alt="pic"></p><table><tr><td>1</td></tr></table>',
				100
			)
		).toEqual({
			html: '<p>Short</p>',
			truncated: true
		});
	});

	it('counts wide characters double', () => {
		expect(text(htmlExcerpt(`<p>${'漢'.repeat(20)}</p>`, 10).html)).toBe('漢'.repeat(5));
	});
});

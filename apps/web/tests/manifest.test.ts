import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';

const read = (name: string) => readFileSync(new URL('../' + name, import.meta.url));

describe('installable shell', () => {
  it('links the manifest and applies a restrictive content policy', () => {
    const html = read('index.html').toString();
    expect(html).toContain('href="/manifest.webmanifest"');
    expect(html).toContain('Content-Security-Policy');
    expect(html).toContain("script-src 'self'");
    expect(html).toContain("object-src 'none'");
    expect(html).not.toMatch(/unsafe-(inline|eval)/);
  });
  it('ships launch metadata and actual 192, 512 and maskable icons', () => {
    const manifest = JSON.parse(read('public/manifest.webmanifest').toString());
    expect(manifest).toMatchObject({ name: 'WinterWise', display: 'standalone', start_url: '/', scope: '/' });
    expect(manifest.icons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sizes: '192x192' }),
        expect.objectContaining({ sizes: '512x512' }),
        expect.objectContaining({ purpose: 'maskable' }),
      ]),
    );
    for (const icon of manifest.icons) {
      const png = read('public' + icon.src);
      expect(png.subarray(1, 4).toString()).toBe('PNG');
      expect(png.readUInt32BE(16) + 'x' + png.readUInt32BE(20)).toEqual(icon.sizes);
    }
  });
});

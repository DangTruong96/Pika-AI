import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Regression tests for the fullscreen viewer "Select" flow
 * (hooks/usePika.ts `handleSelectFromViewer`).
 *
 * Repro (round 4, 2026-12-10): the viewer hands `handleSelectFromViewer`
 * the URL of the item on screen, but history items and extracted items
 * are `blob:` object URLs (`URL.createObjectURL`), not `data:` URLs.
 * `dataURLtoFile` only understands `data:` URLs: for any other string
 * without a comma it silently returned an empty 0-byte File, so
 * - selecting a history item in the mobile viewer built an empty file,
 *   then `createThumbnail` rejected on it and the selection died as an
 *   unhandled rejection (viewer closed, nothing selected, no error), and
 * - selecting an extracted item never reached the outfit handler at all
 *   (the branch only switched to the Studio tab and dropped the file).
 *
 * The fix: `urlToFile` resolves both `data:` URLs (existing path) and
 * `blob:` URLs (via fetch), and throws on anything else instead of
 * manufacturing an empty file; `dataURLtoFile` itself now throws on a
 * non-`data:` URL rather than silently returning that empty file.
 * No live Gemini key is used.
 */

const mockGenerateContent = vi.hoisted(() => vi.fn());

vi.mock('@google/genai', () => ({
  GoogleGenAI: class {
    models = {
      generateContent: mockGenerateContent,
      get: vi.fn(),
    };
  },
  Modality: { IMAGE: 'IMAGE', TEXT: 'TEXT' },
}));

import {
  dataURLtoFile,
  urlToFile,
  generateImageFromText,
} from '../services/geminiService';

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const DATA_URL = `data:image/png;base64,${Buffer.from(PNG_BYTES).toString('base64')}`;
const BLOB_URL = 'blob:http://localhost:3000/550e8400-e29b-41d4-a716-446655440000';

beforeEach(() => {
  process.env.API_KEY = 'AIza-test-key-1234567890';
  mockGenerateContent.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.API_KEY;
});

describe('dataURLtoFile — non-data URLs must fail loudly', () => {
  it('a blob: URL throws instead of silently returning an empty File', () => {
    expect(() => dataURLtoFile(BLOB_URL, 'selected.png')).toThrow(/data:/);
  });

  it('an https: URL throws instead of silently returning an empty File', () => {
    expect(() => dataURLtoFile('https://example.com/x.png', 'selected.png')).toThrow(
      /data:/,
    );
  });

  it('a real data: URL still round-trips byte-for-byte', async () => {
    const file = dataURLtoFile(DATA_URL, 'selected.png');
    expect(file.type).toBe('image/png');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(PNG_BYTES);
  });
});

describe('urlToFile — the viewer Select path', () => {
  it('resolves a blob: URL to a File with the fetched bytes and type', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        blob: async () => new Blob([PNG_BYTES], { type: 'image/png' }),
      })),
    );
    const file = await urlToFile(BLOB_URL, 'selected.png');
    expect(file).toBeInstanceOf(File);
    expect(file.type).toBe('image/png');
    expect(file.size).toBe(PNG_BYTES.length);
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(PNG_BYTES);
  });

  it('passes a data: URL through without fetching', async () => {
    const fetchSpy = vi.fn(async () => {
      throw new Error('fetch must not be called for data: URLs');
    });
    vi.stubGlobal('fetch', fetchSpy);
    const file = await urlToFile(DATA_URL, 'selected.png');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(PNG_BYTES);
  });

  it('throws on an unfetchable blob: URL instead of returning an empty File', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 404, blob: async () => new Blob([]) })),
    );
    await expect(urlToFile(BLOB_URL, 'selected.png')).rejects.toThrow();
  });

  it('throws on an unsupported scheme instead of returning an empty File', async () => {
    await expect(urlToFile('https://example.com/x.png', 'selected.png')).rejects.toThrow();
  });
});

describe('generateImageFromText — a transient failure must not regenerate finished images', () => {
  it('a 429 on image 3 of 3 retries only image 3 (4 calls, not 6)', async () => {
    const imageResponse = (tag: string) => ({
      candidates: [
        {
          content: {
            parts: [{ inlineData: { mimeType: 'image/png', data: tag } }],
          },
        },
      ],
      text: undefined as string | undefined,
    });
    let callCount = 0;
    mockGenerateContent.mockImplementation(async () => {
      callCount++;
      if (callCount === 3) {
        throw new Error('429 RESOURCE_EXHAUSTED: quota exceeded for this model');
      }
      return imageResponse(`IMG${callCount}`);
    });

    const urls = await generateImageFromText('a cat', 3, '1:1');
    expect(urls).toHaveLength(3);
    // Old code wrapped the whole loop in one withErrorHandling: the 429 on
    // call 3 discarded images 1–2 and regenerated all three (6 calls).
    // Per-image retry re-issues only the failed image (4 calls total).
    expect(callCount).toBe(4);
    expect(urls[0]).toContain('IMG1');
    expect(urls[1]).toContain('IMG2');
    expect(urls[2]).toContain('IMG4');
  }, 15000);
});

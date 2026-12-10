
/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
*/

import { GoogleGenAI, GenerateContentResponse, Modality } from "@google/genai";
import { resolveApiKey } from "./apiKey";
import { applyReplacements } from "../utils/promptTemplate";
import { ID_PHOTO_SIZES } from "../utils/idPhoto";

// --- ERROR CLASSES ---
export class RateLimitError extends Error {
    constructor(message: string = 'Rate limit exceeded after retries.') {
        super(message);
        this.name = 'RateLimitError';
    }
}
export class APIError extends Error { constructor(message: string = 'An API error occurred.') { super(message); this.name = 'APIError'; } }
export class NetworkError extends APIError { constructor() { super('Could not connect to the API service.'); this.name = 'NetworkError'; } }
export class InvalidInputError extends APIError { constructor(message: string = 'The API received invalid input.') { super(message); this.name = 'InvalidInputError'; } }
export class ContentSafetyError extends APIError { constructor(message: string = 'The request was blocked due to content safety policies.') { super(message); this.name = 'ContentSafetyError'; } }
export class ModelExecutionError extends APIError { constructor(message: string = 'The AI model failed to execute.') { super(message); this.name = 'ModelExecutionError'; } }
export class MissingApiKeyError extends APIError { constructor(message: string = 'No Gemini API key is configured. Add your own key in Settings (BYOK).') { super(message); this.name = 'MissingApiKeyError'; } }


// --- TYPE DEFINITIONS ---
export interface WebGroundingAttribution {
  // Both fields optional to match the @google/genai SDK's GroundingChunkWeb shape.
  uri?: string;
  title?: string;
}

export interface GroundingChunk {
  web?: WebGroundingAttribution;
}

export interface ImageResponse {
  imageUrl: string;
  sources: GroundingChunk[];
}

export interface CreativePromptResponse {
  prompt: string;
  sources: GroundingChunk[];
}

interface IdPhotoOptionsBase {
  backgroundColor: 'white' | 'blue' | 'gray' | 'green';
  size: '3x4' | '4x6' | '2x2' | '3.5x4.5' | '5x5' | '2x3' | '2.4x3' | '4x5';
}
interface StandardIdPhotoOptions extends IdPhotoOptionsBase {
  type: 'standard';
  gender: 'male' | 'female';
  expression: 'neutral' | 'smile' | 'keep' | 'big-smile';
  outfit: 'suit' | 'blouse' | 'collared-shirt-m' | 'collared-shirt-f' | 'ao-dai';
  hairstyle: 'keep' | 'professional-short' | 'professional-tied-back' | 'professional-neat-down' | 'male-neat' | 'male-short' | 'male-medium' | 'long-hair';
  customPrompt?: string;
}
interface NewbornIdPhotoOptions extends IdPhotoOptionsBase {
    type: 'newborn';
}
export type IdPhotoOptions = StandardIdPhotoOptions | NewbornIdPhotoOptions;

/**
 * Model IDs, verified against Google's official Gemini API documentation
 * (ai.google.dev/gemini-api/docs/models and the Nano Banana image-generation
 * guide) in October 2026:
 * - Image generation/editing: gemini-3.1-flash-image ("Nano Banana 2"), the
 *   documented high-efficiency image workhorse and Google's stated migration
 *   target from both gemini-2.5-flash-image and the shut-down Imagen 4.
 * - Text / prompt drafting: gemini-2.5-flash (current stable Flash text model).
 */
export const MODELS = {
    image: 'gemini-3.1-flash-image',
    text: 'gemini-2.5-flash',
} as const;

// --- API KEY / CLIENT MANAGEMENT (BYOK) ---
// The deployed app runs with the end user's own key, stored only in their
// browser (see services/apiKey.ts). The build-time process.env.API_KEY is
// kept as a development fallback for the owner's local flow (.env.local).
let cachedClient: GoogleGenAI | null = null;
let cachedClientKey: string | null = null;

export const getAIClient = (): GoogleGenAI => {
    const apiKey = resolveApiKey(process.env.API_KEY);
    if (!apiKey) {
        throw new MissingApiKeyError();
    }
    if (!cachedClient || cachedClientKey !== apiKey) {
        cachedClient = new GoogleGenAI({ apiKey });
        cachedClientKey = apiKey;
    }
    return cachedClient;
};

/** True when a usable key exists (stored BYOK key or dev fallback). */
export const hasConfiguredApiKey = (): boolean => resolveApiKey(process.env.API_KEY) !== null;

/**
 * Validates a user-pasted key with one lightweight live API call (a model
 * metadata lookup — no generation, no content is sent). Resolves when the
 * key is accepted; rejects with the usual typed API errors otherwise.
 */
export const validateApiKey = async (apiKey: string): Promise<void> => {
    const key = apiKey.trim();
    if (!key) {
        throw new InvalidInputError('The API key is empty.');
    }
    return withErrorHandling(async () => {
        const client = new GoogleGenAI({ apiKey: key });
        await client.models.get({ model: MODELS.text });
    });
};

const promptCache = new Map<string, string>();

export async function getPrompt(path: string, replacements: Record<string, any> = {}): Promise<string> {
    let template = promptCache.get(path);
    if (!template) {
        const response = await fetch(`${import.meta.env.BASE_URL}prompts/${path}`);
        if (!response.ok) {
            throw new Error(`Failed to fetch prompt: ${path}`);
        }
        template = await response.text();
        promptCache.set(path, template);
    }

    return applyReplacements(template, replacements);
}


// --- UTILITY FUNCTIONS ---
export const dataURLtoFile = (dataUrl: string, filename: string): File => {
    if (!dataUrl) {
        // Return a dummy file to prevent crashes downstream.
        console.error("dataURLtoFile received a null or undefined dataUrl.");
        return new File([], filename);
    }
    if (!dataUrl.startsWith('data:')) {
        // A blob: or remote URL has no comma-separated base64 payload, so
        // the old fallthrough below used to return a silent 0-byte File
        // that then corrupted every downstream step (empty upload to the
        // model, thumbnail decode failure). Fail loudly instead; callers
        // holding a non-data: URL must go through urlToFile.
        throw new Error('dataURLtoFile expects a data: URL');
    }
    const arr = dataUrl.split(',');
    if (arr.length < 2 || !arr[0] || !arr[1]) {
        console.error("Invalid data URL format", dataUrl.substring(0, 30));
        return new File([], filename);
    }
    const mimeMatch = arr[0].match(/:(.*?);/);
    if (!mimeMatch) {
        throw new Error('Could not parse MIME type from data URL');
    }
    const mime = mimeMatch[1];
    const bstr = atob(arr[1]);
    let n = bstr.length;
    const u8arr = new Uint8Array(n);
    while (n--) {
        u8arr[n] = bstr.charCodeAt(n);
    }
    return new File([u8arr], filename, { type: mime });
};

/**
 * Builds a File from any image URL the app can show: a `data:` URL
 * (model results, canvas exports) via dataURLtoFile, or a `blob:` object
 * URL (history items, extracted items) via fetch. Anything else throws
 * instead of manufacturing a silent 0-byte File.
 */
export const urlToFile = async (url: string, filename: string): Promise<File> => {
    if (url.startsWith('data:')) {
        return dataURLtoFile(url, filename);
    }
    if (url.startsWith('blob:')) {
        const response = await fetch(url);
        if (!response.ok) {
            throw new Error(`Could not fetch image from URL (HTTP ${response.status}).`);
        }
        const blob = await response.blob();
        return new File([blob], filename, { type: blob.type });
    }
    throw new Error('urlToFile expects a data: or blob: image URL.');
};

export const fileToGenerativePart = async (file: File) => {
    if (!file) {
        throw new Error("fileToGenerativePart received a null or undefined file.");
    }
    const base64EncodedDataPromise = new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
          if (typeof reader.result === 'string') {
              resolve(reader.result.split(',')[1]);
          } else {
              reject(new Error("Failed to read file as data URL."));
          }
      };
      reader.onerror = (error) => reject(error);
      reader.readAsDataURL(file);
    });
    return {
      inlineData: {
        data: await base64EncodedDataPromise,
        mimeType: file.type,
      },
    };
};

export async function withErrorHandling<T>(apiCall: () => Promise<T>): Promise<T> {
    const MAX_RETRIES = 3;
    const INITIAL_DELAY = 1000; // 1 second

    for (let i = 0; i < MAX_RETRIES; i++) {
        try {
            return await apiCall();
        } catch (err: unknown) {
            // Errors already classified by the service layer are final and
            // must never be remapped below: a missing BYOK key is a
            // configuration state, not an API failure, and InvalidInputError
            // / ContentSafetyError / ModelExecutionError carry both the
            // class the UI branches on and the detail message (the model's
            // own explanation, the blocked categories). Remapping them to a
            // generic APIError would lose both.
            if (err instanceof APIError) {
                throw err;
            }
            console.error(`Gemini Service Error (Attempt ${i + 1}/${MAX_RETRIES}):`, err);
            
            let messageContent = '';
            if (err instanceof Error) {
                messageContent = err.message;
            } else {
                try {
                    // A lot of API errors are JSON objects stringified
                    messageContent = JSON.stringify(err);
                } catch {
                    messageContent = String(err);
                }
            }
            
            const lowerCaseMessage = messageContent.toLowerCase();

            const isRateLimitError = lowerCaseMessage.includes('rate limit') || lowerCaseMessage.includes('429') || lowerCaseMessage.includes('resource_exhausted') || lowerCaseMessage.includes('quota');
            
            // Check if it's a rate limit error and if we can still retry
            if (isRateLimitError && i < MAX_RETRIES - 1) {
                const delay = INITIAL_DELAY * Math.pow(2, i);
                console.log(`Rate limit hit. Retrying in ${delay}ms...`);
                await new Promise(resolve => setTimeout(resolve, delay));
                continue; // retry the loop
            }

            // If it's not a retriable error, or if we've exhausted retries, throw the final typed error.
            if (err instanceof TypeError && err.message.toLowerCase().includes('failed to fetch')) {
                throw new NetworkError();
            }
            if (lowerCaseMessage.includes('api key') || lowerCaseMessage.includes('permission denied')) {
                throw new InvalidInputError("Invalid API Key or permissions.");
            }
            if (lowerCaseMessage.includes('400') || lowerCaseMessage.includes('invalid argument') || lowerCaseMessage.includes('malformed') || lowerCaseMessage.includes('unsupported image format')) {
                throw new InvalidInputError("The request was malformed or contained unsupported content.");
            }
            if (lowerCaseMessage.includes('[safety]') || (lowerCaseMessage.includes('blocked') && lowerCaseMessage.includes('safety'))) {
                throw new ContentSafetyError();
            }
            if (lowerCaseMessage.includes('500') || lowerCaseMessage.includes('internal error') || lowerCaseMessage.includes('service unavailable')) {
                throw new ModelExecutionError("The AI service is currently unavailable.");
            }
            if (isRateLimitError) { // This will be hit on the last retry
                let detailedMessage = messageContent;
                try {
                    const errorObj = (typeof err === 'object' && err !== null) ? err : JSON.parse(messageContent);
                    if (errorObj?.error?.message) {
                        detailedMessage = errorObj.error.message;
                    } else if (errorObj?.message) {
                        detailedMessage = errorObj.message;
                    }
                } catch (e) {
                    // Parsing failed, use the stringified content
                }
                throw new RateLimitError(detailedMessage);
            }
            
            // Fallback for other errors from the SDK or network
            throw new APIError(messageContent || 'An unknown API error occurred.');
        }
    }
    // This part should not be reachable, but is required for TypeScript to be happy.
    throw new APIError('Exhausted all retries.');
}

// --- IMPLEMENTED API FUNCTIONS ---

/**
 * Collects every inline image part of the first candidate as data URLs.
 * A missing/empty candidate list yields an empty array — never a crash —
 * so callers can classify the failure instead of tripping on
 * `candidates[0].content`.
 */
const collectImageUrls = (response: GenerateContentResponse): string[] => {
    const urls: string[] = [];
    const parts = response.candidates?.[0]?.content?.parts;
    if (parts) {
        for (const part of parts) {
            if (part.inlineData) {
                urls.push(`data:${part.inlineData.mimeType};base64,${part.inlineData.data}`);
            }
        }
    }
    return urls;
};

/**
 * Throws the most specific error for a response that carried no image:
 * the model's own text explanation when there is one, a safety error for
 * blocked content, otherwise a plain model-execution failure.
 */
const throwNoImageError = (response: GenerateContentResponse): never => {
    // If no image part was found, check for a text response which might contain an error message.
    const textResponse = (response.text || '').trim();

    if (textResponse) {
        // If we found text but no image, the model probably explained why it failed.
        throw new ModelExecutionError(`The AI model returned a text response instead of an image: "${textResponse}"`);
    }

    // If there's no image and no text, check for other reasons like safety blocks.
    const candidate = response.candidates?.[0];
    if (candidate) {
        const finishReason = candidate.finishReason as string | undefined;
        if (finishReason && finishReason !== 'STOP' && finishReason !== 'FINISH_REASON_UNSPECIFIED') {
            const safetyRatings = (candidate.safetyRatings || []) as { category: string, probability: string, blocked?: boolean }[];
            if (safetyRatings.some(r => r.blocked)) {
                 const blockedCategories = safetyRatings
                    .filter(r => r.blocked)
                    .map(r => r.category.replace('HARM_CATEGORY_', ''))
                    .join(', ');
                throw new ContentSafetyError(`Request blocked for safety reasons: ${blockedCategories}. Finish reason: ${finishReason}.`);
            }
            throw new ModelExecutionError(`Image generation failed. Finish reason: ${finishReason}.`);
        }
    }

    throw new ModelExecutionError("No image found in the response from the AI model, and no explanation was provided.");
};

export async function getImageUrlFromResponse(response: GenerateContentResponse): Promise<ImageResponse> {
    const candidate = response.candidates?.[0];
    const sources = candidate?.groundingMetadata?.groundingChunks ?? [];
    const imageUrls = collectImageUrls(response);

    if (imageUrls.length > 0) {
        return { imageUrl: imageUrls[0], sources };
    }

    throwNoImageError(response);
}

export const generateImageFromText = async (prompt: string, numberOfImages: number, aspectRatio: '1:1' | '16:9' | '9:16' | '4:3' | '3:4'): Promise<string[]> => {
    // Imagen 4 was shut down in the Gemini API (Google's migration guide
    // points text-to-image to the Nano Banana image models via
    // generateContent), so this now generates with MODELS.image and
    // issues one request per requested image.
    //
    // Each image gets its own withErrorHandling: a transient rate limit
    // on image 3 of 4 used to discard images 1–2 and regenerate the
    // whole batch on retry (up to 3 attempts × N paid generations for N
    // requested images). Retrying only the failed image keeps the
    // already-paid results.
    const results: string[] = [];
    for (let i = 0; i < numberOfImages; i++) {
        const imageUrl = await withErrorHandling(async () => {
            const response = await getAIClient().models.generateContent({
                model: MODELS.image,
                contents: { parts: [{ text: prompt }] },
                config: {
                    responseModalities: [Modality.IMAGE],
                    imageConfig: { aspectRatio },
                },
            });
            const { imageUrl } = await getImageUrlFromResponse(response);
            return imageUrl;
        });
        results.push(imageUrl);
    }

    if (results.length === 0) {
        throw new ModelExecutionError("No image was generated by the model.");
    }

    return results;
};

export const generateEditedImageWithMask = (imageFile: File, prompt: string, maskDataUrl?: string): Promise<ImageResponse> => {
    return withErrorHandling(async () => {
        const identityCore = await getPrompt('cores/retouch_identity.txt');
        const forensicReconstructionEngine = await getPrompt('cores/retouch_forensic.txt');
        const superResolutionEngine = await getPrompt('cores/retouch_superres.txt');
        const unificationEngine = await getPrompt('cores/retouch_unification.txt');
        const bodyformIntegrity = await getPrompt('cores/retouch_bodyform.txt');
        const photorealisticLightingEngine = await getPrompt('cores/studio_lighting.txt');
        const masterPrompt = await getPrompt('generateEditedImageWithMaskStream.txt', {
            identityCore,
            forensicReconstructionEngine,
            superResolutionEngine,
            unificationEngine,
            bodyformAndSilhouetteIntegrity: bodyformIntegrity,
            photorealisticLightingEngine,
            prompt
        });

        const textPart = { text: masterPrompt };
        const imagePart = await fileToGenerativePart(imageFile);
        
        const parts: any[] = [textPart, imagePart];

        if (maskDataUrl) {
            const maskFile = dataURLtoFile(maskDataUrl, 'mask.png');
            const maskPart = await fileToGenerativePart(maskFile);
            parts.push(maskPart);
        }

        const response = await getAIClient().models.generateContent({
            model: MODELS.image,
            contents: { parts },
            config: {
                responseModalities: [Modality.IMAGE],
            },
        });
        
        return getImageUrlFromResponse(response);
    });
}

export const generateFilteredImage = async (imageFile: File, prompt: string): Promise<ImageResponse> => {
    return withErrorHandling(async () => {
        const imagePart = await fileToGenerativePart(imageFile);
        const foundationalRestoration = await getPrompt('cores/filter_restoration.txt');
        const identityCore = await getPrompt('cores/filter_identity.txt');
        const finalPrompt = await getPrompt('generateFilteredImage.txt', {
            foundationalRestorationAddendum: foundationalRestoration,
            identityCore: identityCore,
            prompt
        });

        const response = await getAIClient().models.generateContent({
            model: MODELS.image,
            contents: { parts: [imagePart, { text: finalPrompt }] },
            config: {
                responseModalities: [Modality.IMAGE],
            },
        });
        return getImageUrlFromResponse(response);
    });
};

export const generateAdjustedImage = async (imageFile: File, prompt: string): Promise<ImageResponse> => {
    return withErrorHandling(async () => {
        const imagePart = await fileToGenerativePart(imageFile);
        const identityCore = await getPrompt('cores/adjust_identity.txt');
        
        let finalPrompt: string;

        try {
            JSON.parse(prompt); // Check if it's a valid JSON string
            if (prompt.includes('"phiên_bản"') || prompt.includes('"phiên bản"') || prompt.includes('"version"')) {
                 const forensicReconstructionEngine = await getPrompt('cores/adjust_forensic.txt');
                 const superResolutionEngine = await getPrompt('cores/adjust_superres.txt');
                 finalPrompt = await getPrompt('generateAdjustedImageAdvanced.txt', {
                    identityCore: identityCore,
                    forensicReconstructionEngine: forensicReconstructionEngine,
                    superResolutionEngine: superResolutionEngine,
                    prompt
                 });
            } else {
                throw new Error("Not a known advanced JSON prompt.");
            }
        } catch (e) {
            const foundationalRestoration = await getPrompt('cores/adjust_restoration.txt');
            finalPrompt = await getPrompt('generateAdjustedImageSimple.txt', {
                foundationalRestorationAddendum: foundationalRestoration,
                identityCore: identityCore,
                prompt
            });
        }
        
        const response = await getAIClient().models.generateContent({
            model: MODELS.image,
            contents: { parts: [imagePart, { text: finalPrompt }] },
            config: { 
                responseModalities: [Modality.IMAGE],
            },
        });
        return getImageUrlFromResponse(response);
    });
};

export const generateExpandedImage = async (imageDataUrl: string, prompt: string): Promise<ImageResponse> => {
    return withErrorHandling(async () => {
        const imageFile = dataURLtoFile(imageDataUrl, 'expand-base.png');
        const imagePart = await fileToGenerativePart(imageFile);
        const foundationalRestoration = await getPrompt('cores/expand_restoration.txt');
        const identityCore = await getPrompt('cores/retouch_identity.txt');
        const anatomicalIntegrity = await getPrompt('cores/anatomicalIntegrityV1_0_VI.txt');

        const finalPrompt = await getPrompt('generateExpandedImage.txt', {
            foundationalRestorationAddendum: foundationalRestoration,
            identityCore: identityCore,
            anatomicalIntegrity: anatomicalIntegrity,
            prompt
        });

        const response = await getAIClient().models.generateContent({
            model: MODELS.image,
            contents: { parts: [imagePart, { text: finalPrompt }] },
            config: {
                responseModalities: [Modality.IMAGE],
            },
        });
        return getImageUrlFromResponse(response);
    });
};

export const generateExtractedItem = async (imageFile: File, prompt: string): Promise<string[]> => {
    return withErrorHandling(async () => {
        const imagePart = await fileToGenerativePart(imageFile);
        const fullPrompt = await getPrompt('generateExtractedItem.txt', { prompt });
        const response = await getAIClient().models.generateContent({
            model: MODELS.image,
            contents: { parts: [imagePart, { text: fullPrompt }] },
            config: { responseModalities: [Modality.IMAGE] },
        });
        const results = collectImageUrls(response);
        if (results.length === 0) {
            throwNoImageError(response);
        }
        return results;
    });
};

export const generateIdPhoto = async (imageFile: File, options: IdPhotoOptions): Promise<ImageResponse> => {
    return withErrorHandling(async () => {
        // Mappings from keys to Vietnamese descriptions for the AI model
        const outfitMap: Record<StandardIdPhotoOptions['outfit'], string> = {
            'suit': 'Áo vest đen công sở hiện đại, form dáng chuẩn, kèm áo sơ mi trắng và cà vạt (nếu là nam), toát lên vẻ chuyên nghiệp, thành đạt.',
            'blouse': 'Áo sơ mi nữ kiểu blouse màu trắng tinh khôi, thiết kế thanh lịch, cổ tròn hoặc cổ trụ, chất liệu mềm mại.',
            'collared-shirt-m': 'Áo sơ mi nam trắng cao cấp, cổ đức đứng dáng, không cà vạt, cài cúc gọn gàng, phong cách doanh nhân trẻ.',
            'collared-shirt-f': 'Áo sơ mi trắng nữ công sở, cổ đức, form dáng ôm vừa vặn, lịch sự và trang nhã.',
            'ao-dai': 'Áo dài Việt Nam truyền thống màu trắng, chất liệu lụa mềm mại, cổ đứng thấp, tôn vinh vẻ đẹp dịu dàng.',
        };

        const hairMap: Record<StandardIdPhotoOptions['hairstyle'], string> = {
            'keep': 'Giữ nguyên kiểu tóc hiện tại nhưng làm cho tóc bóng mượt, vào nếp gọn gàng, loại bỏ tóc con lòa xòa.',
            'professional-short': 'Kiểu tóc Bob hiện đại (nữ) hoặc cắt ngắn gọn gàng, vén nhẹ sau tai, tạo cảm giác năng động, chuyên nghiệp.',
            'professional-tied-back': 'Tóc được buộc đuôi ngựa thấp hoặc búi gọn gàng sau gáy, lộ rõ vầng trán và đôi tai, tác phong nghiêm túc.',
            'professional-neat-down': 'Tóc xõa dài thẳng mượt, vén gọn hai bên tai để lộ rõ khuôn mặt và đôi tai, suôn mượt óng ả.',
            'long-hair': 'MỆNH LỆNH GHI ĐÈ TUYỆT ĐỐI (ABSOLUTE PRIORITY OVERRIDE): BỎ QUA HOÀN TOÀN tóc thật của người trong ảnh. Bất kể tóc gốc là tóc ngắn, đầu trọc, tóc tém hay tóc nam, bạn BẮT BUỘC phải thay thế nó bằng một mái tóc dài ngang lưng, dày, đen nhánh, suôn mượt và nữ tính. Việc vẽ tóc ngắn là một THẤT BẠI CỰC KỲ NGHIÊM TRỌNG. Tóc mới phải vén gọn sau tai để lộ rõ 100% hai tai. Hãy tưởng tượng bạn đang đội một bộ tóc giả dài tuyệt đẹp cho họ. KHÔNG ĐƯỢC GIỮ LẠI TÓC NGẮN.',
            'male-neat': 'Kiểu tóc nam Undercut hoặc Side Part 7/3 vuốt keo gọn gàng, lịch lãm, lộ trán sáng sủa.',
            'male-short': 'Kiểu tóc nam cắt ngắn (Crew Cut/Buzz Cut) gọn gàng, nam tính, sạch sẽ.',
            'male-medium': 'Kiểu tóc nam layer Hàn Quốc có độ dài vừa phải, tỉa layer tự nhiên, vuốt nhẹ tạo kiểu.',
        };

        const expressionMap: Record<StandardIdPhotoOptions['expression'], string> = {
            'keep': 'Giữ nguyên biểu cảm gốc',
            'neutral': 'Biểu cảm nghiêm túc, không cười',
            'smile': 'Cười mỉm nhẹ nhàng, tự nhiên',
            'big-smile': 'Cười tươi, rạng rỡ (nếu phù hợp với quy định ảnh thẻ)',
        };

        const backgroundMap: Record<IdPhotoOptionsBase['backgroundColor'], string> = {
            'white': 'trắng',
            'blue': 'xanh dương',
            'gray': 'xám',
            'green': 'xanh lá',
        };
        
        // Size descriptions/ratios live in utils/idPhoto.ts (unit tested).
        const sizeSpec = ID_PHOTO_SIZES[options.size];

        const imagePart = await fileToGenerativePart(imageFile);
        const isNewborn = options.type === 'newborn';

        const identityCore = isNewborn 
            ? await getPrompt('cores/identityCoreNewbornV70_0_VI.txt') 
            : await getPrompt('cores/identityCoreV70_0_VI.txt');

        const superResolutionEngine = await getPrompt('cores/idphoto_superres.txt');
        const bodyformAndSilhouetteIntegrity = await getPrompt('cores/idphoto_bodyform.txt');

        const promptParams = {
            identityCore,
            superResolutionEngine,
            bodyformAndSilhouetteIntegrity,
            photoType: options.type,
            size: sizeSpec.descriptionVi,
            size_ratio: sizeSpec.ratio,
            backgroundColor: backgroundMap[options.backgroundColor],
            gender: options.type === 'standard' ? (options.gender === 'male' ? 'Nam' : 'Nữ') : 'Không áp dụng',
            outfit: options.type === 'standard' ? outfitMap[options.outfit] : 'Thực thi GIAO THỨC XỬ LÝ TRANG PHỤC CHO TRẺ SƠ SINH v1.0.',
            hairstyle: options.type === 'standard' ? hairMap[options.hairstyle] : 'Giữ nguyên tuyệt đối tóc gốc',
            expression: options.type === 'standard' ? expressionMap[options.expression] : 'Giữ nguyên tuyệt đối biểu cảm gốc',
            customInstructions: options.type === 'standard' ? (options.customPrompt || 'Không có') : 'Không có, và cấm tuyệt đối mọi sự thay đổi không được yêu cầu.'
        };

        const prompt = await getPrompt('generateIdPhoto.txt', promptParams);
        
        const response = await getAIClient().models.generateContent({
            model: MODELS.image,
            contents: { parts: [imagePart, { text: prompt }] },
            config: { responseModalities: [Modality.IMAGE] },
        });
        return getImageUrlFromResponse(response);
    });
};

export const generateCompositeImage = async (subjectImages: File[], prompt: string, outfitDescription: string, objectFiles: File[] = []): Promise<ImageResponse> => {
    return withErrorHandling(async () => {
        if (subjectImages.length < 1) {
            throw new InvalidInputError("Composite generation requires at least one subject image.");
        }
        if (subjectImages.length > 7) {
            throw new InvalidInputError("Composite generation supports a maximum of 7 subjects.");
        }

        const hierarchyOfTruth = await getPrompt('cores/hierarchy_of_truth.txt');
        const identityCore = await getPrompt('cores/studio_identity.txt');
        const physicalInteractionEngine = await getPrompt('cores/studio_physicalInteraction.txt');
        const unificationEngine = await getPrompt('cores/studio_unification.txt');
        const forensicReconstructionEngine = await getPrompt('cores/studio_forensic.txt');
        const bodyformIntegrity = await getPrompt('cores/studio_bodyform.txt');
        const lightingEngine = await getPrompt('cores/studio_lighting.txt');
        
        const finalPrompt = await getPrompt('generateCompositeImage.txt', {
            hierarchyOfTruth,
            identityCore,
            physicalInteractionEngine,
            unificationEngine,
            forensicReconstructionEngine,
            bodyformAndSilhouetteIntegrity: bodyformIntegrity,
            photorealisticLightingEngine: lightingEngine,
            prompt,
            outfitDescription,
        });
        
        const parts: any[] = [{ text: finalPrompt }];

        // Add labeled subjects
        for (let i = 0; i < subjectImages.length; i++) {
            const file = subjectImages[i];
            parts.push({ text: `--- SUBJECT ${i + 1} ---` });
            const imagePart = await fileToGenerativePart(file);
            parts.push(imagePart);
        }

        // Add labeled objects
        if (objectFiles.length > 0) {
            for (let i = 0; i < objectFiles.length; i++) {
                const file = objectFiles[i];
                parts.push({ text: `--- OBJECT ${i + 1} ---` });
                const objectPart = await fileToGenerativePart(file);
                parts.push(objectPart);
            }
        }
        
        const response = await getAIClient().models.generateContent({
            model: MODELS.image,
            contents: { parts },
            config: {
                responseModalities: [Modality.IMAGE],
            },
        });
        return getImageUrlFromResponse(response);
    });
};

export const generatePhotoshootImage = async (imageFile: File, prompt: string, outfitDescription: string, styleFile: File | null, objectFiles: File[] = []): Promise<ImageResponse> => {
    return withErrorHandling(async () => {
        // The styleFile is used upstream in `usePika.ts` to generate the text prompts.
        // Per the user's critical request, the styleFile ITSELF MUST NOT be sent to the image generation model
        // to prevent biometric contamination. The text prompts are sufficient.
        
        // Therefore, we will always use the directive for "no style file" because this generation call will never include a visual style reference.
        const criticalDirective = await getPrompt('photoshootCriticalDirectiveNoStyleFile.txt');

        const hierarchyOfTruth = await getPrompt('cores/hierarchy_of_truth.txt');
        const restorationAddendum = await getPrompt('cores/studio_restoration.txt');
        const identityCore = await getPrompt('cores/studio_identity.txt');
        const physicalInteractionEngine = await getPrompt('cores/studio_physicalInteraction.txt');
        const unificationEngine = await getPrompt('cores/studio_unification.txt');
        const forensicReconstructionEngine = await getPrompt('cores/studio_forensic.txt');
        const bodyformIntegrity = await getPrompt('cores/studio_bodyform.txt');
        const lightingEngine = await getPrompt('cores/studio_lighting.txt');

        const fullPrompt = await getPrompt('photoshootFullPrompt.txt', {
            hierarchyOfTruth,
            restorationAddendum,
            identityCore,
            physicalInteractionEngine,
            unificationEngine,
            forensicReconstructionEngine,
            bodyformAndSilhouetteIntegrity: bodyformIntegrity,
            photorealisticLightingEngine: lightingEngine,
            criticalDirective,
            prompt,
            outfitDescription
        });
        
        const parts: any[] = [{ text: fullPrompt }];

        // Add labeled subject image
        parts.push({ text: "--- SUBJECT IMAGE (BIOMETRIC SOURCE - DO NOT CHANGE) ---" });
        parts.push(await fileToGenerativePart(imageFile));

        // CRITICAL FIX: The styleFile is NEVER sent to the image generation model.
        // It is only used to generate text prompts in the hook.
        
        // Add labeled objects
        if (objectFiles.length > 0) {
            for (let i = 0; i < objectFiles.length; i++) {
                const file = objectFiles[i];
                parts.push({ text: `--- OBJECT ${i + 1} ---` });
                parts.push(await fileToGenerativePart(file));
            }
        }
        
        const response = await getAIClient().models.generateContent({
            model: MODELS.image,
            contents: { parts },
            config: {
                responseModalities: [Modality.IMAGE],
            },
        });
        return getImageUrlFromResponse(response);
    });
};

export const generateCreativePrompt = async (subjectFiles: File[], styleFile: File | null, outfitFiles: File[], keywords?: string): Promise<CreativePromptResponse> => {
    return withErrorHandling(async () => {
        if (subjectFiles.length === 0) {
            throw new InvalidInputError("Creative Assistant requires at least one subject image.");
        }

        const keywordsPhrase = keywords && keywords.trim() ? ` and the user's keywords: "${keywords.trim()}"` : "";
        const systemInstruction = await getPrompt('creativePromptStudio.txt', { keywords_phrase: keywordsPhrase });
        
        const allParts: any[] = [{ text: systemInstruction }];

        // Add subjects
        for (const [index, file] of subjectFiles.entries()) {
            allParts.push({ text: `--- SUBJECT IMAGE ${index + 1} ---` });
            allParts.push(await fileToGenerativePart(file));
        }
        
        // Add style image
        if (styleFile) {
            allParts.push({ text: '--- STYLE IMAGE ---' });
            allParts.push(await fileToGenerativePart(styleFile));
        }

        // Add outfit/object images
        for (const [index, file] of outfitFiles.entries()) {
            allParts.push({ text: `--- OBJECT/OUTFIT IMAGE ${index + 1} ---` });
            allParts.push(await fileToGenerativePart(file));
        }
        
        const response = await getAIClient().models.generateContent({
            model: MODELS.text,
            contents: { parts: allParts },
            config: {
                tools: [{googleSearch: {}}],
            }
        });

        const prompt = (response.text || '').trim();
        const sources = response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];

        return { prompt, sources };
    });
};

export const inferOutfitFromPrompt = async (photoshootPrompt: string, subjectImages: File[]): Promise<string> => {
    return withErrorHandling(async () => {
        const prompt = await getPrompt('inferOutfitFromPrompt.txt', { photoshootPrompt });
        
        const parts: any[] = [{ text: prompt }];
        const imagePartPromises = subjectImages.map(file => fileToGenerativePart(file));
        const resolvedImageParts = await Promise.all(imagePartPromises);
        parts.push(...resolvedImageParts);

        const response = await getAIClient().models.generateContent({
            model: MODELS.text,
            contents: { parts },
        });
        return response.text || '';
    });
};

export const generatePromptFromStyleImage = async (styleFile: File, describeOutfitOnly: boolean): Promise<string> => {
    return withErrorHandling(async () => {
        const imagePart = await fileToGenerativePart(styleFile);
        let prompt;
        if (describeOutfitOnly) {
            prompt = await getPrompt('promptFromStyleImageOutfitOnly.txt');
        } else {
            prompt = await getPrompt('promptFromStyleImageScene.txt');
        }
        
        const response = await getAIClient().models.generateContent({
            model: MODELS.text,
            contents: { parts: [imagePart, { text: prompt }] },
        });
        return response.text || '';
    });
};

export const generateOutfitDescriptionFromFiles = async (outfitFiles: File[]): Promise<string> => {
    return withErrorHandling(async () => {
        if (outfitFiles.length === 0) {
            throw new InvalidInputError("At least one outfit file is required.");
        }

        const prompt = outfitFiles.length > 1
            ? await getPrompt('promptFromMultipleStyleImagesOutfitOnly.txt')
            : await getPrompt('promptFromStyleImageOutfitOnly.txt');

        const imagePartPromises = outfitFiles.map(file => fileToGenerativePart(file));
        const resolvedImageParts = await Promise.all(imagePartPromises);
        
        const allParts: any[] = [{ text: prompt }];
        allParts.push(...resolvedImageParts);
        
        const response = await getAIClient().models.generateContent({
            model: MODELS.text,
            contents: { parts: allParts },
        });
        return response.text || '';
    });
};

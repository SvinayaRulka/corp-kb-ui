export const textEncoder = new TextEncoder();
export const textDecoder = new TextDecoder('utf-8');

export function encodeBase64(text) {
  const input = String(text ?? '');
  const bytes = textEncoder.encode(input);
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

export function decodeBase64(base64) {
  const raw = String(base64 ?? '');
  const cleaned = raw.replace(/\s+/g, '');
  if (cleaned.length === 0) return '';
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned) || cleaned.length % 4 === 1) {
    throw new Error('Некорректная строка Base64');
  }
  let binary;
  try {
    binary = atob(cleaned);
  } catch (error) {
    throw new Error('Некорректная строка Base64', { cause: error });
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return textDecoder.decode(bytes);
}

export const encodeBase64Utf8 = encodeBase64;
export const decodeBase64Utf8 = decodeBase64;

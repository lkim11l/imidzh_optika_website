import sharp from 'sharp';

// One recipe for the offline catalog and the runtime storage fallback.
export const maxInput = 5 * 1024 * 1024;
export function encodeProductImage(input,width) {
  return sharp(input,{limitInputPixels:40_000_000}).rotate()
    .resize({width,withoutEnlargement:true}).webp({quality:80}).toBuffer();
}

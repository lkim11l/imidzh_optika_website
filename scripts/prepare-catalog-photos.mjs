// Offline only. Run manually on a directory of new, already published UUIDs.
// Never read API credentials, rewrite a previous UUID or fetch on server boot.
import {createHash} from 'node:crypto';
import {readFile,readdir,mkdir,writeFile,stat,rename} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {imageWidths,validImageFile} from '../dist/assets/data/product-images.js';
import {encodeProductImage,maxInput} from '../server/encode-product-image.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');

export async function addCatalogPhotos(input,serverDir=fileURLToPath(new URL('../server/',import.meta.url))) {
  const dest = join(serverDir,'catalog-webp'), index = join(serverDir,'catalog-webp.json');
  const manifest = JSON.parse(await readFile(index,'utf8'));
  const entries = (await readdir(input,{withFileTypes:true})).filter(e=>e.isFile() && validImageFile(e.name));
  if (!entries.length) throw Error('No UUID-named product photos in input directory');
  await mkdir(dest,{recursive:true});
  let added = 0;
  for (const {name} of entries) {
    const source = join(input,name);
    if ((await stat(source)).size > maxInput) throw Error('Oversize image: '+name);
    const raw = await readFile(source);
    for (const width of imageWidths) {
      const key = name+'.'+width+'.webp', path = join(dest,key);
      const body = await encodeProductImage(raw,width), digest = hash(body);
      if (manifest[key] && manifest[key] !== digest) throw Error('Use a new UUID for replacements: '+name);
      try {
        await writeFile(path,body,{flag:'wx'});
        added++;
      } catch (e) {
        if (e.code !== 'EEXIST' || !(await readFile(path)).equals(body)) throw e;
      }
      manifest[key] = digest;
    }
  }
  const sorted = Object.fromEntries(Object.keys(manifest).sort().map(key=>[key,manifest[key]]));
  const temp = index+'.'+process.pid+'.tmp';
  await writeFile(temp,JSON.stringify(sorted,null,2)+'\n',{flag:'wx'});
  await rename(temp,index);
  return {photos:entries.length,added};
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  if (process.argv.length!==3) throw Error('Usage: node scripts/prepare-catalog-photos.mjs <local-photo-directory>');
  console.log(await addCatalogPhotos(resolve(process.argv[2])));
}

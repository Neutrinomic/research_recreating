import {prepare} from './rotation14.mjs';
export {args,verify} from './rotation14.mjs';
export async function seed(ctx) {
  return prepare(ctx,'series',true);
}

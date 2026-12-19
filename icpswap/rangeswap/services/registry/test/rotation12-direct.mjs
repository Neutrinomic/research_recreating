import {prepare} from './rotation12.mjs';
export {args,verify} from './rotation12.mjs';
export async function seed(ctx) {
  return prepare(ctx,'direct',true);
}

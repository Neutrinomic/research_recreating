import {prepare} from './rotation11.mjs';
export {args,verify} from './rotation11.mjs';
export async function seed(ctx) {
  return prepare(ctx,'linked',true);
}

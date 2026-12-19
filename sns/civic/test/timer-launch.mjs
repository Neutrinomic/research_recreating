import {runLaunch} from './launch.mjs';
export {args} from './harness.mjs';
export async function seed(ctx) {
  const {summary} = await runLaunch(ctx, {timer: true});
  console.log('Sale closed and 1,000 buyers settled in 63 timer turns. The next turn activated governance.', summary);
  return summary;
}

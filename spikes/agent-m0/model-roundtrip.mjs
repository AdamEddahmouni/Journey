import { writeFileSync } from 'node:fs';
import { askModel } from './model-client.mjs';

const result = await askModel({
  imagePath: process.argv[2],
  instruction: process.argv[3] ?? 'Click the OK button.',
});
writeFileSync('model-result.json', JSON.stringify(result, null, 2));
console.log(result);

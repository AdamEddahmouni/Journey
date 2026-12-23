import { readFileSync } from 'node:fs';

const endpoint = process.env.JOURNEY_AI_ENDPOINT ?? 'http://127.0.0.1:8080/v1';
const modelName = process.env.JOURNEY_AI_MODEL ?? 'local';

export async function askModel({ imagePath, instruction }) {
  const image = readFileSync(imagePath).toString('base64');
  const body = {
    model: modelName,
    stream: true,
    max_tokens: 256,
    temperature: 0,
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: `${instruction}\nAnswer with JSON only: {"action":"click","x":0,"y":0,"reason":"..."} where x and y are pixel coordinates in the image.`,
          },
          { type: 'image_url', image_url: { url: `data:image/png;base64,${image}` } },
        ],
      },
    ],
  };

  const started = performance.now();
  let firstTokenAt = 0;
  let text = '';
  const res = await fetch(`${endpoint}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);

  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const data = line.slice(6).trim();
      if (data === '[DONE]') continue;
      const delta = JSON.parse(data).choices?.[0]?.delta?.content ?? '';
      if (delta && !firstTokenAt) firstTokenAt = performance.now() - started;
      text += delta;
    }
  }
  return { firstTokenMs: firstTokenAt, totalMs: performance.now() - started, text };
}

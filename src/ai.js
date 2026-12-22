// One place that talks to a model. Everything else gets parsed JSON back.
// env.AI is the Workers AI binding; tests and the eval script pass any object with run(model, input).
export const MODELS = {
  check: (env) => env.CHECK_MODEL || '@cf/meta/llama-3.1-8b-instruct-fast',
  compile: (env) => env.COMPILE_MODEL || '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
};

export async function runJson(env, model, { system, user, schema, maxTokens = 300, timeoutMs = 8000 }) {
  const call = env.AI.run(model, {
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    response_format: { type: 'json_schema', json_schema: schema },
    max_tokens: maxTokens,
    temperature: 0,
  });
  let timer;
  const timeout = new Promise((_, no) => { timer = setTimeout(() => no(new Error('AI timeout')), timeoutMs); });
  try {
    const res = await Promise.race([call, timeout]);
    // JSON mode returns an object; some models return a JSON string instead.
    const out = res?.response ?? res;
    return typeof out === 'string' ? JSON.parse(out.replace(/^```(json)?|```$/g, '').trim()) : out;
  } finally {
    clearTimeout(timer);
  }
}

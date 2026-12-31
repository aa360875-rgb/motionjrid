import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { ModelError, OUTPUT, type Model } from './model.ts';

/** Returns null when no key is configured; the app then runs without AI. */
export function claude(): Model | null {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  const client = new Anthropic();
  return async ({ system, user, model, effort, key }) => {
    try {
      const res = await client.beta.messages.parse({
        model, max_tokens: 16000, system,
        messages: [{ role: 'user', content: user }],
        output_config: { effort, format: betaZodOutputFormat(OUTPUT[key]) },
        betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
      });
      if (res.stop_reason !== 'end_turn') throw new ModelError(`Claude ما كمّل الجواب (${res.stop_reason}). جرّب مرة ثانية.`);
      return { data: res.parsed_output, tokensIn: res.usage.input_tokens, tokensOut: res.usage.output_tokens };
    } catch (e) {
      if (e instanceof ModelError) throw e;
      if (e instanceof Anthropic.AuthenticationError) throw new ModelError('مفتاح Claude غير صحيح. راجع ملف \u200E.env\u200E.');
      if (e instanceof Anthropic.RateLimitError) throw new ModelError('وصلت حد الاستخدام عند Claude. انتظر شوية وجرّب.');
      if (e instanceof Anthropic.APIConnectionError) throw new ModelError('ما گدرت أوصل لـ Claude. تأكد من الإنترنت.');
      throw new ModelError('صار خطأ عند Claude. جرّب مرة ثانية.', { cause: e });
    }
  };
}

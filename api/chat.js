// Vercel Serverless Function: /api/chat
// 加入免費層最速穩定的 gemini-3.1-flash-lite 與 gemini-3.5-flash-lite 接力，並精準回傳錯誤原因

const MODEL_CASCADE = [
  { id: 'gemini-3.1-flash-lite', thinkingLevel: 'MINIMAL' },
  { id: 'gemini-3.5-flash-lite', thinkingLevel: 'MINIMAL' },
  { id: 'gemini-helium', thinkingLevel: 'MINIMAL' },
  { id: 'gemini-3.8-flash', thinkingLevel: 'LOW' }
];

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const rawKeys = process.env.GEMINI_API_KEY || '';
  const apiKeys = rawKeys.split(',').map(k => k.trim()).filter(Boolean);
  if (!apiKeys.length) {
    return res.status(500).json({ error: 'Server missing GEMINI_API_KEY', detail: '請到 Vercel Environment Variables 設定 GEMINI_API_KEY' });
  }

  try {
    const { prompt } = req.body || {};
    if (!prompt || typeof prompt !== 'string') {
      return res.status(400).json({ error: 'Missing prompt' });
    }

    const reqStart = Date.now();
    const OVERALL_BUDGET_MS = 9200;
    const startKeyIdx = Math.floor(Math.random() * apiKeys.length);
    let lastStatus = 503;
    let lastDetail = '';

    for (let mIdx = 0; mIdx < MODEL_CASCADE.length; mIdx++) {
      const remaining = OVERALL_BUDGET_MS - (Date.now() - reqStart);
      if (remaining < 1500) break;

      const { id: upstreamModel, thinkingLevel } = MODEL_CASCADE[mIdx];

      for (let kOffset = 0; kOffset < apiKeys.length; kOffset++) {
        const innerRemaining = OVERALL_BUDGET_MS - (Date.now() - reqStart);
        if (innerRemaining < 1500) break;

        const apiKey = apiKeys[(startKeyIdx + kOffset) % apiKeys.length];
        const controller = new AbortController();
        const perTryMs = mIdx === 0 ? 5500 : 3500;
        const timeoutId = setTimeout(() => controller.abort(), Math.min(perTryMs, innerRemaining));

        try {
          const response = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(upstreamModel)}:generateContent?key=${encodeURIComponent(apiKey)}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: controller.signal,
              body: JSON.stringify({
                contents: [{ role: 'user', parts: [{ text: prompt.slice(0, 6000) }] }],
                generationConfig: {
                  responseMimeType: 'application/json',
                  maxOutputTokens: 512,
                  thinkingConfig: { thinkingLevel }
                }
              })
            }
          );

          if (response.ok) {
            const data = await response.json();
            const parts = data?.candidates?.[0]?.content?.parts || [];
            const textPart = parts.find(p => p.text && !p.thought) || parts[0];
            const raw = textPart?.text || '';
            const cleaned = raw.replace(/```json|```/gi, '').trim();

            let parsed;
            try {
              parsed = JSON.parse(cleaned);
            } catch (_) {
              const match = cleaned.match(/\{[\s\S]*\}/);
              parsed = match ? JSON.parse(match[0]) : { reply: cleaned.slice(0, 140), delta: 4, forceGhost: false };
            }

            return res.status(200).json({
              reply: String(parsed.reply || '哈哈幾有趣喎～'),
              delta: Number(parsed.delta) || 0,
              forceGhost: Boolean(parsed.forceGhost),
              modelUsed: upstreamModel
            });
          }

          lastStatus = response.status;
          const errText = await response.text();
          lastDetail = `[${upstreamModel}] HTTP ${response.status}: ${errText}`;
        } catch (err) {
          lastStatus = 504;
          lastDetail = `[${upstreamModel}] ${err.message || 'Timeout'}`;
        } finally {
          clearTimeout(timeoutId);
        }
      }
    }

    return res.status(lastStatus).json({
      error: `AI 請求失敗 (HTTP ${lastStatus})`,
      detail: lastDetail.slice(0, 320)
    });
  } catch (err) {
    return res.status(500).json({ error: 'Internal Server Error', detail: err.message });
  }
}

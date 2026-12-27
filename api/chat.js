// Vercel Serverless Function: /api/chat
// 1. 關閉 2.5 模型 Thinking，回覆速度由 10+ 秒壓縮至 ~1 秒，徹底解決 Vercel 10 秒超時
// 2. 多模型自動接力（每個模型獨立免費額度，撞 429 即刻換下一個模型頂上）
// 3. 支援多條 GEMINI_API_KEY（用逗號分隔 KEY1,KEY2,KEY3）自動輪流分流

const MODEL_CASCADE = [
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-2.0-flash'
];

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const rawKeys = process.env.GEMINI_API_KEY || '';
  const apiKeys = rawKeys.split(',').map(k => k.trim()).filter(Boolean);
  if (!apiKeys.length) {
    return res.status(500).json({ error: 'Server missing GEMINI_API_KEY' });
  }

  try {
    const { prompt } = req.body || {};
    if (!prompt || typeof prompt !== 'string') {
      return res.status(400).json({ error: 'Missing prompt' });
    }

    // 隨機揀一條起始 Key 做分流，撞錯就輪去下一條
    const startKeyIdx = Math.floor(Math.random() * apiKeys.length);
    let lastStatus = 500;
    let lastDetail = '';

    for (let mIdx = 0; mIdx < MODEL_CASCADE.length; mIdx++) {
      const upstreamModel = MODEL_CASCADE[mIdx];

      for (let kOffset = 0; kOffset < apiKeys.length; kOffset++) {
        const apiKey = apiKeys[(startKeyIdx + kOffset) % apiKeys.length];
        const controller = new AbortController();
        // 每次嘗試最多等 6 秒，確保有時間切去後備模型而唔會撞爆 Vercel 10 秒限制
        const timeoutId = setTimeout(() => controller.abort(), 6000);

        try {
          const generationConfig = {
            responseMimeType: 'application/json',
            maxOutputTokens: 220,
            temperature: 0.9
          };
          // 關鍵：關閉 Gemini 2.5 思考模式，回覆即刻變快 5–10 倍
          if (upstreamModel.startsWith('gemini-2.5')) {
            generationConfig.thinkingConfig = { thinkingBudget: 0 };
          }

          const response = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(upstreamModel)}:generateContent?key=${encodeURIComponent(apiKey)}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: controller.signal,
              body: JSON.stringify({
                contents: [{ role: 'user', parts: [{ text: prompt.slice(0, 6000) }] }],
                generationConfig
              })
            }
          );

          if (response.ok) {
            const data = await response.json();
            const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
            const cleaned = raw.replace(/```json|```/gi, '').trim();

            let parsed;
            try {
              parsed = JSON.parse(cleaned);
            } catch (_) {
              const match = cleaned.match(/\{[\s\S]*\}/);
              parsed = match ? JSON.parse(match[0]) : { reply: cleaned.slice(0, 140), delta: 3, forceGhost: false };
            }

            return res.status(200).json({
              reply: String(parsed.reply || '哈哈幾有趣喎～'),
              delta: Number(parsed.delta) || 0,
              forceGhost: Boolean(parsed.forceGhost),
              modelUsed: upstreamModel
            });
          }

          lastStatus = response.status;
          lastDetail = await response.text();
          // 400 / 403 / 404 / 429 / 5xx 全部繼續試下一條 Key 或下一個模型
        } catch (err) {
          lastStatus = 504;
          lastDetail = err.message || 'Timeout';
        } finally {
          clearTimeout(timeoutId);
        }
      }
    }

    return res.status(lastStatus).json({
      error: 'All Gemini models/keys failed',
      detail: lastDetail.slice(0, 300)
    });
  } catch (err) {
    return res.status(500).json({ error: 'Internal Server Error', detail: err.message });
  }
}

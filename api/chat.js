// Vercel Serverless Function: /api/chat
// 1. 使用 2026 年底最新免費支援模型：gemini-helium → gemini-3.5-flash-lite → gemini-3.8-flash → gemini-3.6-flash
// 2. 用 thinkingLevel: "MINIMAL" / "LOW" 壓縮思考時間至 ~1 秒，避免撞爆 Vercel 10 秒超時
// 3. 移除 Gemini 3/4 不支援嘅舊參數（temperature / thinkingBudget），避免 400 錯誤

const MODEL_CASCADE = [
  { id: 'gemini-helium', thinkingLevel: 'MINIMAL' },
  { id: 'gemini-3.5-flash-lite', thinkingLevel: 'LOW' },
  { id: 'gemini-3.8-flash', thinkingLevel: 'LOW' },
  { id: 'gemini-3.6-flash', thinkingLevel: 'LOW' }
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

    const startKeyIdx = Math.floor(Math.random() * apiKeys.length);
    let lastStatus = 500;
    let lastDetail = '';

    for (let mIdx = 0; mIdx < MODEL_CASCADE.length; mIdx++) {
      const { id: upstreamModel, thinkingLevel } = MODEL_CASCADE[mIdx];

      for (let kOffset = 0; kOffset < apiKeys.length; kOffset++) {
        const apiKey = apiKeys[(startKeyIdx + kOffset) % apiKeys.length];
        const controller = new AbortController();
        // 每個模型最多等 6 秒，確保有時間切去後備模型而唔會觸發 Vercel 504
        const timeoutId = setTimeout(() => controller.abort(), 6000);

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
                  maxOutputTokens: 1024,
                  thinkingConfig: { thinkingLevel }
                }
              })
            }
          );

          if (response.ok) {
            const data = await response.json();
            const parts = data?.candidates?.[0]?.content?.parts || [];
            // 跳過 thought 區塊，只攞真正輸出文字
            const textPart = parts.find(p => p.text && !p.thought) || parts[0];
            const raw = textPart?.text || '';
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
          lastDetail = `[${upstreamModel}] ${await response.text()}`;
        } catch (err) {
          lastStatus = 504;
          lastDetail = `[${upstreamModel}] ${err.message || 'Timeout'}`;
        } finally {
          clearTimeout(timeoutId);
        }
      }
    }

    return res.status(lastStatus).json({
      error: 'All Gemini models failed',
      detail: lastDetail.slice(0, 300)
    });
  } catch (err) {
    return res.status(500).json({ error: 'Internal Server Error', detail: err.message });
  }
}

// Vercel Serverless Function: /api/chat
// 把你的 GEMINI_API_KEY 安全藏在 Vercel 環境變數，支援 12 種語氣對話與即時生成獨立開場白

const ALLOWED_MODELS = [
  'gemini-helium',
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-4-neon',
  'gemini-4-carbon'
];

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'Server missing GEMINI_API_KEY' });
  }

  try {
    const { prompt, model } = req.body || {};
    if (!prompt || typeof prompt !== 'string') {
      return res.status(400).json({ error: 'Missing prompt' });
    }

    const chosenModel = ALLOWED_MODELS.includes(model) ? model : 'gemini-helium';

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(chosenModel)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt.slice(0, 8000) }] }],
          generationConfig: {
            responseMimeType: 'application/json'
          }
        })
      }
    );

    if (!response.ok) {
      const errText = await response.text();
      return res.status(response.status).json({ error: 'Gemini API error', detail: errText });
    }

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
      forceGhost: Boolean(parsed.forceGhost)
    });
  } catch (err) {
    return res.status(500).json({ error: 'Internal Server Error', detail: err.message });
  }
}

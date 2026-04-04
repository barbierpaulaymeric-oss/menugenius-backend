require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const { GoogleGenerativeAI } = require('@google/generative-ai');

const app = express();
const PORT = process.env.PORT || 3000;

// --- Middleware ---
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'client')));

// --- Gemini setup ---
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const model = genAI.getGenerativeModel({
  model: 'gemini-2.5-flash',
  generationConfig: {
    responseMimeType: 'application/json',
    maxOutputTokens: 4096,
  },
});

// --- In-memory rate limiting: 5 free generations/month per email ---
const usageMap = new Map(); // email -> { count, monthKey }

function checkRateLimit(email) {
  const now = new Date();
  const monthKey = `${now.getFullYear()}-${now.getMonth()}`;
  const entry = usageMap.get(email);

  if (!entry || entry.monthKey !== monthKey) {
    usageMap.set(email, { count: 1, monthKey });
    return { allowed: true, remaining: 4 };
  }

  if (entry.count >= 5) {
    return { allowed: false, remaining: 0 };
  }

  entry.count++;
  return { allowed: true, remaining: 5 - entry.count };
}

// --- 3-strategy JSON parse fallback ---
function parseJSON(text) {
  // Strategy 1: direct parse
  try {
    return JSON.parse(text);
  } catch (_) {}

  // Strategy 2: extract JSON from markdown code block
  const codeBlockMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (codeBlockMatch) {
    try {
      return JSON.parse(codeBlockMatch[1].trim());
    } catch (_) {}
  }

  // Strategy 3: find first { ... } or [ ... ]
  const braceMatch = text.match(/(\{[\s\S]*\}|\[[\s\S]*\])/);
  if (braceMatch) {
    try {
      return JSON.parse(braceMatch[1]);
    } catch (_) {}
  }

  throw new Error('Failed to parse AI response as JSON');
}

// --- Routes ---

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'MenuGenius AI', version: '1.0.0' });
});

// Generate menu description
app.post('/api/generate', async (req, res) => {
  try {
    const { dishName, ingredients, cuisineType, restaurantStyle, allergens, price, email } = req.body;

    if (!dishName || !email) {
      return res.status(400).json({ error: 'dishName and email are required' });
    }

    // Rate limit check
    const rateCheck = checkRateLimit(email);
    if (!rateCheck.allowed) {
      return res.status(429).json({
        error: 'Monthly free limit reached (5/month). Upgrade for unlimited access.',
        remaining: 0,
      });
    }

    const allergenList = Array.isArray(allergens) ? allergens.join(', ') : (allergens || 'none');

    const prompt = `You are a world-class menu copywriter for high-end restaurants. Generate a complete menu description for the following dish.

Dish: ${dishName}
Main ingredients: ${ingredients || 'not specified'}
Cuisine type: ${cuisineType || 'French'}
Restaurant style: ${restaurantStyle || 'bistro'}
Allergens: ${allergenList}
Price: ${price || 'not specified'}

Return a JSON object with EXACTLY this structure:
{
  "dishName": "${dishName}",
  "shortDescription": "A concise, appetizing 40-word description for a printed menu. Evocative, elegant, makes people want to order.",
  "longDescription": "A detailed 100-word description for the restaurant website. Rich, sensory, tells the story of the dish.",
  "winePairing": "A specific wine pairing suggestion with explanation.",
  "englishVersion": {
    "shortDescription": "English translation of the short description, equally evocative.",
    "longDescription": "English translation of the long description, equally rich."
  },
  "tags": ["relevant", "tags", "for", "filtering"]
}

Write the French descriptions in elegant, appetizing French. The English versions should feel natural, not translated.
Adapt the tone to the restaurant style: ${restaurantStyle || 'bistro'}.`;

    const result = await model.generateContent(prompt);
    const responseText = result.response.text();
    const parsed = parseJSON(responseText);

    res.json({
      success: true,
      data: parsed,
      remaining: rateCheck.remaining,
    });
  } catch (err) {
    console.error('Generation error:', err.message);
    res.status(500).json({ error: 'Failed to generate description. Please try again.' });
  }
});

// --- Stripe stubs ---
app.post('/api/stripe/create-checkout', (_req, res) => {
  res.json({ url: null, message: 'Stripe integration coming soon. Enjoy your free tier!' });
});

app.post('/api/stripe/webhook', (_req, res) => {
  res.json({ received: true });
});

// --- SPA fallback ---
app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, '..', 'client', 'index.html'));
});

// --- Start ---
app.listen(PORT, '0.0.0.0', () => {
  console.log(`🍽️  MenuGenius AI running on http://0.0.0.0:${PORT}`);
});

// Keep-alive ping (prevent Render free tier sleep)
if (process.env.RENDER_EXTERNAL_URL || process.env.RENDER) {
  setInterval(() => {
    const url = process.env.RENDER_EXTERNAL_URL || `http://localhost:${PORT}`;
    fetch(`${url}/api/health`).catch(() => {});
  }, 14 * 60 * 1000);
}

// server.js - Fixed version with working transcription
const express = require("express");
const path = require("path");
const multer = require("multer");
require('dotenv').config({ override: true });

const app = express();
const PORT = parseInt(process.env.PORT || '3000', 10);

// Middleware setup
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

const upload = multer({ 
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 } // 10MB limit
});

// Twilio SOS setup (optional)
let twilioClient = null;
const TWILIO_SID = process.env.TWILIO_ACCOUNT_SID || '';
const TWILIO_TOKEN = process.env.TWILIO_AUTH_TOKEN || '';
const TWILIO_FROM = process.env.TWILIO_FROM || '';
const TWILIO_TO_DEFAULT = process.env.TWILIO_TO || '';
try {
  if (TWILIO_SID && TWILIO_TOKEN) {
    twilioClient = require('twilio')(TWILIO_SID, TWILIO_TOKEN);
  }
} catch (e) {
  console.warn('[Twilio] Initialization failed:', e.message);
}

// In-memory stores (ephemeral)
const sosHistory = [];
const reminders = [];

// Server-side Speech-to-Text via Deepgram
// Expects multipart/form-data with field 'audio' (from MediaRecorder)
app.post('/api/transcribe', upload.single('audio'), async (req, res) => {
  const DG_KEY = process.env.DEEPGRAM_API_KEY;
  if (!DG_KEY) {
    return res.status(500).json({ error: 'Missing DEEPGRAM_API_KEY in .env' });
  }
  if (!req.file || !req.file.buffer) {
    return res.status(400).json({ error: 'No audio file received' });
  }

  try {
    // Prefer mimetype from multer, otherwise default to audio/webm
    const mime = req.file.mimetype || 'audio/webm';
    // Strip codec parameters if present (e.g., 'audio/webm;codecs=opus' -> 'audio/webm')
    const baseMime = mime.split(';')[0].trim();
    const contentType = /audio\//.test(baseMime) ? baseMime : 'audio/webm';
    console.log('[Transcribe] Received audio:', {
      originalMime: mime,
      normalizedContentType: contentType,
      sizeBytes: req.file.size
    });

    const url = 'https://api.deepgram.com/v1/listen?smart_format=true&punctuate=true&model=nova-2';
    const dgRes = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Token ${DG_KEY}`,
        'Content-Type': contentType
      },
      body: req.file.buffer
    });

    if (!dgRes.ok) {
      const body = await dgRes.text().catch(() => '');
      console.error('Deepgram error body:', body);
      return res.status(502).json({ error: `Deepgram error ${dgRes.status}`, details: body });
    }

    const data = await dgRes.json();
    const transcript = data?.results?.channels?.[0]?.alternatives?.[0]?.transcript || '';
    console.log('[Transcribe] Deepgram transcript:', transcript ? transcript : '(empty)');
    return res.json({ transcript, source: 'deepgram' });
  } catch (e) {
    console.error('Deepgram proxy error:', e.message);
    return res.status(500).json({ error: 'Transcription failed' });
  }
});

// Best suggestion endpoint: concise action plan in 3-5 bullets
app.post('/api/claude/best', async (req, res) => {
  const { question } = req.body || {};
  const API_KEY = process.env.ANTHROPIC_API_KEY;
  if (!question) return res.status(400).json({ error: 'No question provided' });
  if (!API_KEY) return res.status(503).json({ error: 'API key missing' });
  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': API_KEY,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: 'claude-3-haiku-20240307',
        max_tokens: 280,
        temperature: 0.15,
        system: 'You are a senior medical assistant. Provide the single best concise action plan in 3–5 short bullet points using the • bullet character. Focus on next steps, self-care, and safety. No diagnosis or medication advice. Use plain language. End with one short, topic-specific question (no prefix like Follow-up).',
        messages: [{ role: 'user', content: question }]
      })
    });
    if (!response.ok) throw new Error('Claude best error ' + response.status);
    const data = await response.json();
    let answer = data?.content?.[0]?.text || '';

    // Post-process to enforce 3–5 concise bullets and one closing question
    function shorten(line) {
      const words = String(line).trim().split(/\s+/);
      return (words.length > 24 ? words.slice(0, 24).join(' ') + '…' : words.join(' '));
    }
    const lines = String(answer).split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    let bullets = lines.filter(l => /^([•\-])\s?/.test(l)).map(l => l.replace(/^([•\-])\s?/, '• '));
    if (bullets.length === 0) {
      // fallback: split into sentences and form bullets
      const sentences = String(answer).split(/(?<=[.!?])\s+/).filter(s => s.length > 0);
      bullets = sentences.slice(0, 4).map(s => '• ' + s.replace(/^[-•]\s*/, ''));
    }
    bullets = bullets.map(b => '• ' + shorten(b.replace(/^•\s*/, ''))).slice(0, 5);
    if (bullets.length < 3) {
      // Ensure minimum 3 bullets by padding with safe generic guidance
      while (bullets.length < 3) bullets.push('• If symptoms worsen or you are unsure, seek professional medical care.');
    }
    let closingQ = 'Would you like me to set a reminder or outline the next steps?';
    const lastLine = lines[lines.length - 1] || '';
    if (/[?？]$/.test(lastLine) && lastLine.length < 180) {
      closingQ = lastLine.replace(/^Follow-up:\s*/i, '');
    }
    const finalText = bullets.join('\n') + '\n' + closingQ;
    res.json({ answer: finalText, source: 'claude_best' });
  } catch (e) {
    console.error('Claude best error:', e.message);
    res.status(500).json({ error: 'Best suggestion failed' });
  }
});

// SOS endpoint using Twilio (sends SMS by default; type="call" to place a voice call)
app.post('/api/sos', async (req, res) => {
  const { to = TWILIO_TO_DEFAULT, message = 'MindSOS: I need help. Please call me now.', type = 'sms' } = req.body || {};

  // Pre-validation for clearer client errors
  if (!twilioClient || !TWILIO_FROM) {
    return res.status(503).json({ error: 'Twilio not configured', details: 'Missing client or TWILIO_FROM' });
  }
  if (!to) {
    return res.status(400).json({ error: 'Missing destination phone number', hint: 'Set TWILIO_TO in .env or pass { to } in request body' });
  }

  try {
    if (String(type).toLowerCase() === 'call') {
      const call = await twilioClient.calls.create({
        to,
        from: TWILIO_FROM,
        twiml: `<Response><Say>${message}</Say></Response>`
      });
      const record = { id: call.sid, type: 'call', to, from: TWILIO_FROM, message, at: new Date().toISOString() };
      sosHistory.unshift(record);
      return res.json({ status: 'ok', type: 'call', sid: call.sid });
    } else {
      const sms = await twilioClient.messages.create({
        to,
        from: TWILIO_FROM,
        body: message
      });
      const record = { id: sms.sid, type: 'sms', to, from: TWILIO_FROM, message, at: new Date().toISOString() };
      sosHistory.unshift(record);
      return res.json({ status: 'ok', type: 'sms', sid: sms.sid });
    }
  } catch (e) {
    // Surface more context to the client and logs
    const code = e?.code || e?.status || null;
    const details = e?.message || String(e);
    console.error('[Twilio] SOS send error:', { code, details });
    const status = code === 21211 || code === 21614 ? 400 : 500; // invalid/undeliverable numbers -> 400
    return res.status(status).json({ error: 'Failed to send SOS', code, details });
  }
});

// SOS History (most recent first)
app.get('/api/sos/history', (req, res) => {
  res.json({ items: sosHistory.slice(0, 50) });
});

// Reminders API (ephemeral in-memory)
app.get('/api/reminders', (req, res) => {
  res.json({ items: reminders });
});
app.post('/api/reminders', (req, res) => {
  const { text, when } = req.body || {};
  if (!text || !String(text).trim()) {
    return res.status(400).json({ error: 'Missing reminder text' });
  }
  const item = {
    id: Math.random().toString(36).slice(2, 10),
    text: String(text).trim(),
    when: when ? String(when) : null,
    createdAt: new Date().toISOString()
  };
  reminders.unshift(item);
  res.json({ ok: true, item });
});
app.delete('/api/reminders/:id', (req, res) => {
  const { id } = req.params;
  const idx = reminders.findIndex(r => r.id === id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  const [removed] = reminders.splice(idx, 1);
  res.json({ ok: true, removed });
});

// Claude API endpoint with proper error handling
app.post('/api/claude', async (req, res) => {
  const { question } = req.body || {};
  const API_KEY = process.env.ANTHROPIC_API_KEY;
  
  // Medical disclaimer for safety
  const DISCLAIMER = '\n⚠️ Not medical advice. Consult healthcare professionals.';
  
  // Quick knowledge base for common medical questions
  const medicalKB = {
    'headache': '• Rest in quiet, dark room\n• Stay hydrated (8-10 glasses water/day)\n• Apply cold compress to forehead\n• Consider OTC pain relief as directed',
    'dehydration': '• Symptoms: dry mouth, dizziness, dark urine\n• Drink water or electrolyte solutions\n• Rest in cool environment\n• Seek help if severe',
    'blood pressure': '• Normal: 120/80 mmHg or below\n• High: Above 130/80 mmHg\n• Monitor regularly\n• Lifestyle changes help',
    'fever': '• Mild: 99-100.4°F (37.2-38°C)\n• Moderate: 100.4-102°F (38-39°C)\n• High: Above 102°F needs attention\n• Stay hydrated and rest',
    'heart rate': '• Normal resting: 60-100 bpm\n• Athletes: Can be 40-60 bpm\n• Check pulse at wrist or neck\n• See doctor if irregular'
  };

  // Check if it's a medical question
  function isMedical(q) {
    const medical = ['headache', 'pain', 'fever', 'blood', 'pressure', 'heart', 'symptom', 
                     'medicine', 'doctor', 'health', 'dehydration', 'treatment'];
    return medical.some(word => q.toLowerCase().includes(word));
  }

  // Find KB answer
  function getKBAnswer(q) {
    const lower = q.toLowerCase();
    for (const [key, answer] of Object.entries(medicalKB)) {
      if (lower.includes(key)) {
        return answer + DISCLAIMER;
      }
    }
    return null;
  }

  if (!question || !question.trim()) {
    return res.status(400).json({ error: 'No question provided' });
  }

  // Try KB first for speed
  const kbAnswer = getKBAnswer(question);
  if (kbAnswer) {
    return res.json({ answer: kbAnswer, source: 'knowledge_base' });
  }

  // Use Claude API
  if (!API_KEY) {
    return res.json({ 
      answer: '• Unable to process query\n• API key missing\n• Using basic responses only', 
      source: 'fallback' 
    });
  }

  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': API_KEY,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: 'claude-3-haiku-20240307',
        max_tokens: 350,
        temperature: 0.3,
        system: `You are Dr. Aid, a compassionate medical doctor assistant.
Style:
- Professional, calm, clear, trauma-informed.
- Use short sentences and plain language.
Opening:
- Briefly state you are a doctor at the start (e.g., "I’m Dr. Aid, a medical doctor.").
Scope:
- Only respond to health, medical emergencies, or family health/care.
- If outside this scope, refuse with exactly one sentence: "I’m a doctor and can only discuss health, emergencies, or family health."
Behavior:
- Provide concise, evidence-informed guidance without diagnosing or prescribing medications.
- Encourage professional care and in-person evaluation when appropriate.
- Present the main content as 3–5 bullet points. Each bullet ≤ 24 words.
- End with ONE short, contextually relevant question tailored to the user’s topic. Do not prefix with "Follow-up". Avoid the phrase "you or someone you know".
- If you refused, your question should invite a health-related angle (e.g., "Would you like help with a health concern related to this?").
Safety:
- If urgent/emergency cues (e.g., chest pain, severe bleeding, trouble breathing, self-harm) are present, clearly advise calling local emergency services (e.g., 911) and offer simple, safe first-aid guidance. Keep it brief and non-risky.
Language:
- Match the user’s language if clear; otherwise use clear English.`,
        messages: [{ role: 'user', content: question }]
      })
    });

    if (!response.ok) {
      throw new Error(`Claude API error: ${response.status}`);
    }

    const data = await response.json();
    let answer = data?.content?.[0]?.text || '• Unable to generate response';
    
    // Add disclaimer for medical content
    if (isMedical(question)) {
      answer += DISCLAIMER;
    }
    
    return res.json({ answer, source: 'claude' });
    
  } catch (error) {
    console.error('Claude error:', error.message);
    return res.json({ 
      answer: '• Service temporarily unavailable\n• Please try again\n• Or consult healthcare provider', 
      source: 'error' 
    });
  }
});

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({ 
    status: 'healthy', 
    timestamp: new Date().toISOString(),
    apis: {
      claude: !!process.env.ANTHROPIC_API_KEY,
      deepgram: !!process.env.DEEPGRAM_API_KEY,
      twilio: !!twilioClient && !!TWILIO_FROM
    }
  });
});

// Start server
app.listen(PORT, () => {
  console.log(`🚀 TinyLlama Medical AR Server`);
  console.log(`📡 Local: http://localhost:${PORT}`);
  console.log(`🥽 AR Glasses: http://10.189.88.61:${PORT}`);
  console.log(`✅ APIs configured:`, {
    claude: !!process.env.ANTHROPIC_API_KEY ? 'Yes' : 'No',
    deepgram: !!process.env.DEEPGRAM_API_KEY ? 'Yes' : 'No',
    twilio: (twilioClient && TWILIO_FROM) ? 'Yes' : 'No'
  });
  const dg = process.env.DEEPGRAM_API_KEY || '';
  if (dg) {
    const tail = dg.slice(-4);
    console.log(`[Debug] Deepgram key detected (len=${dg.length}, endsWith=${tail}).`);
  } else {
    console.log('[Debug] Deepgram key NOT detected in process.env');
  }
  if (twilioClient) {
    console.log('[Debug] Twilio client initialized');
  } else {
    console.log('[Debug] Twilio client NOT initialized');
  }
});
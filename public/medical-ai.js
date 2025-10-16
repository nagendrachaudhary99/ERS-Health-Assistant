// medical-ai.js - Enhanced version with multiple fixes for speech recognition
const statusEl = document.getElementById('status');
const transcriptEl = document.getElementById('transcript');
const responseEl = document.getElementById('response');
const micButton = document.getElementById('micButton');
const textInput = document.getElementById('textInput');
const askButton = document.getElementById('askButton');
const sosButton = document.getElementById('sosButton');
const toggleTextButton = document.getElementById('toggleTextButton');
const chatLogEl = document.getElementById('chatLog');
const bestButton = document.getElementById('bestButton');
const bestSuggestionEl = document.getElementById('bestSuggestion');
const remindersListEl = document.getElementById('remindersList');
const addReminderButton = document.getElementById('addReminderButton');
const reminderTextEl = document.getElementById('reminderText');
const reminderWhenEl = document.getElementById('reminderWhen');
const sosHistoryListEl = document.getElementById('sosHistoryList');

let lastQuestion = '';

// Conversation helpers
function appendChat(role, text) {
  if (!chatLogEl) return;
  const time = new Date().toLocaleTimeString();
  const label = role === 'user' ? 'You' : 'Dr. Aid';
  const block = `【${time}】 ${label}:\n${text.trim()}\n\n`;
  if (chatLogEl.textContent === 'No messages yet.') chatLogEl.textContent = '';
  chatLogEl.textContent += block;
  chatLogEl.scrollTop = chatLogEl.scrollHeight;
}

// MediaRecorder-based audio capture (for Deepgram server-side STT)
let mediaStream = null;
let mediaRecorder = null;
let audioChunks = [];
let isRecording = false;
let chosenMime = 'audio/webm';

function pickSupportedMime() {
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/ogg'
  ];
  for (const c of candidates) {
    if (window.MediaRecorder && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(c)) {
      return c;
    }
  }
  return 'audio/webm';
}

async function startRecording() {
  try {
    chosenMime = pickSupportedMime();
    console.log('Chosen recording MIME type:', chosenMime);
    mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    });
    mediaRecorder = new MediaRecorder(mediaStream, { mimeType: chosenMime });

    // Setup analyser to detect end-of-speech and auto-stop
    let audioContext = null;
    let analyser = null;
    let micSource = null;
    let analyserInterval = null;
    let lastLoudAt = Date.now();
    const SILENCE_THRESHOLD = 10; // 0-255 average energy
    const SILENCE_MS = 3000;      // stop after ~3.0s of silence (more time to speak)

    audioChunks = [];
    mediaRecorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) audioChunks.push(e.data); };
    mediaRecorder.onstart = () => {
      isRecording = true;
      micButton.textContent = '🔴 Recording... Click to stop';
      statusEl.textContent = 'Recording. Speak now.';
      transcriptEl.textContent = '';

      // Create analyser graph
      try {
        audioContext = new (window.AudioContext || window.webkitAudioContext)();
        analyser = audioContext.createAnalyser();
        analyser.fftSize = 2048;
        micSource = audioContext.createMediaStreamSource(mediaStream);
        micSource.connect(analyser);
        const dataArray = new Uint8Array(analyser.frequencyBinCount);
        lastLoudAt = Date.now();
        analyserInterval = setInterval(() => {
          analyser.getByteFrequencyData(dataArray);
          const avg = dataArray.reduce((a,b)=>a+b,0) / dataArray.length;
          if (avg > SILENCE_THRESHOLD) {
            lastLoudAt = Date.now();
            statusEl.textContent = 'Hearing you...';
          } else {
            statusEl.textContent = 'Detecting silence…';
          }
          // If we have had enough silence, stop recording automatically
          if (Date.now() - lastLoudAt > SILENCE_MS && isRecording) {
            try { mediaRecorder.stop(); } catch {}
          }
        }, 120);
      } catch (e) {
        console.warn('Analyser setup failed, fallback to 10s cap:', e);
      }
    };
    mediaRecorder.onstop = async () => {
      isRecording = false;
      micButton.textContent = '🎤 Start Listening';
      statusEl.textContent = 'Processing audio...';

      // Cleanup analyser
      try { if (analyserInterval) clearInterval(analyserInterval); } catch {}
      try { if (audioContext) audioContext.close(); } catch {}

      const blob = new Blob(audioChunks, { type: chosenMime });
      if (!blob || blob.size < 1500) {
        transcriptEl.textContent = 'No speech detected. Try speaking louder or closer to the mic.';
        statusEl.textContent = 'Ready. Click microphone to try again.';
        if (mediaStream) mediaStream.getTracks().forEach(t => t.stop());
        return;
      }

      const form = new FormData();
      form.append('mime', chosenMime);
      form.append('audio', blob, 'speech.webm');

      try {
        const res = await fetch('/api/transcribe', { method: 'POST', body: form });
        if (!res.ok) throw new Error(`Transcribe HTTP ${res.status}`);
        const data = await res.json();
        const text = data?.transcript || '';
        transcriptEl.textContent = text ? `You said: ${text}` : 'No speech detected.';
        if (text) {
          await handleQuery(text);
        } else {
          statusEl.textContent = 'Ready. Click microphone to try again.';
        }
      } catch (err) {
        console.error('Transcribe error:', err);
        transcriptEl.textContent = 'Transcription failed. Please try again.';
        statusEl.textContent = 'Ready. Click microphone to try again.';
      } finally {
        if (mediaStream) mediaStream.getTracks().forEach(t => t.stop());
      }
    };

    // Start with a timeslice so ondataavailable fires periodically on some browsers
    mediaRecorder.start(250);
    // Safety auto-stop after 20 seconds (backup if silence not detected)
    setTimeout(() => { if (isRecording) { try { mediaRecorder.stop(); } catch {} } }, 20000);
  } catch (e) {
    console.error('Mic error:', e);
    statusEl.textContent = `Could not access microphone: ${e?.message || e}`;
  }
}

function stopRecording() {
  if (mediaRecorder && isRecording) {
    mediaRecorder.stop();
  }
}

// Global variables for speech recognition
let recognition = null;
let isListening = false;
let finalTranscript = '';
let recognitionTimeout = null;
let finalizeTimer = null; // debounce timer to auto-submit after final result
let querySubmitted = false; // prevent duplicate submissions

// Initialize and configure speech recognition with better error handling
function initSpeechRecognition() {
  // Check for browser support
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  
  if (!SpeechRecognition) {
    console.error('Speech recognition not supported in this browser');
    statusEl.textContent = 'Speech recognition not supported. Please type your questions.';
    micButton.disabled = true;
    micButton.textContent = '🚫 Not Supported';
    return null;
  }

  try {
    recognition = new SpeechRecognition();
    
    // Configure for better detection
    recognition.continuous = true;  // Keep listening until explicitly stopped
    recognition.interimResults = true;  // Show results while speaking
    recognition.lang = 'en-US';
    recognition.maxAlternatives = 3;  // Get multiple possible interpretations
    
    // Handle successful results
    recognition.onresult = (event) => {
      let interimTranscript = '';
      
      // Process all results from the current session
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const transcript = event.results[i][0].transcript;
        
        if (event.results[i].isFinal) {
          finalTranscript += transcript + ' ';
          transcriptEl.textContent = `You said: ${finalTranscript.trim()}`;
          
          // Clear the timeout since we got a result
          if (recognitionTimeout) {
            clearTimeout(recognitionTimeout);
            recognitionTimeout = null;
          }
        } else {
          interimTranscript += transcript;
        }
      }
      
      // Show interim results in real-time
      if (interimTranscript && !finalTranscript) {
        transcriptEl.textContent = `Hearing: ${interimTranscript}`;
        statusEl.textContent = 'Keep speaking...';
      }
    };

    // Handle when recognition starts
    recognition.onstart = () => {
      console.log('Speech recognition started');
      isListening = true;
      finalTranscript = '';
      querySubmitted = false;
      micButton.textContent = '🔴 Listening... Click to stop';
      statusEl.textContent = 'Listening... Speak now';
      transcriptEl.textContent = 'Waiting for speech...';
      
      // Set a longer timeout (10 seconds) before giving up
      recognitionTimeout = setTimeout(() => {
        if (isListening && !finalTranscript) {
          console.log('No speech detected after 10 seconds');
          recognition.stop();
        }
      }, 10000);
    };

    // Helper to process the final transcript exactly once
    function processFinalTranscriptOnce() {
      const text = (finalTranscript || '').trim();
      if (!text || querySubmitted) return;
      querySubmitted = true;
      statusEl.textContent = 'Processing your speech...';
      micButton.textContent = '🎤 Start Listening';
      try { handleQuery(text); } catch (e) { console.error('handleQuery error:', e); }
    }

    // Handle when recognition ends
    recognition.onend = async () => {
      console.log('Speech recognition ended');
      isListening = false;
      micButton.textContent = '🎤 Start Listening';
      
      // Clear any remaining timeout
      if (recognitionTimeout) {
        clearTimeout(recognitionTimeout);
        recognitionTimeout = null;
      }
      if (finalizeTimer) {
        clearTimeout(finalizeTimer);
        finalizeTimer = null;
      }
      
      // Process the final transcript if we have one (may already be submitted)
      if (finalTranscript && finalTranscript.trim()) {
        processFinalTranscriptOnce();
      } else {
        transcriptEl.textContent = 'No speech detected. Try speaking louder or check your microphone.';
        statusEl.textContent = 'Ready. Click microphone to try again.';
      }
    };

    // Enhanced error handling
    recognition.onerror = (event) => {
      console.error('Speech recognition error:', event.error, event);
      isListening = false;
      micButton.textContent = '🎤 Start Listening';
      
      // Clear timeout on error
      if (recognitionTimeout) {
        clearTimeout(recognitionTimeout);
        recognitionTimeout = null;
      }
      if (finalizeTimer) {
        clearTimeout(finalizeTimer);
        finalizeTimer = null;
      }
      
      // Provide specific error messages
      switch(event.error) {
        case 'no-speech':
          transcriptEl.textContent = 'No speech detected. Make sure your microphone is working and try speaking louder.';
          statusEl.textContent = 'Tip: Check if your microphone is muted or try selecting a different microphone in your system settings.';
          break;
        case 'audio-capture':
          transcriptEl.textContent = 'Microphone not found or not working.';
          statusEl.textContent = 'Please check your microphone connection and browser permissions.';
          break;
        case 'not-allowed':
          transcriptEl.textContent = 'Microphone permission denied.';
          statusEl.textContent = 'Please allow microphone access and refresh the page.';
          // Try to request permission again
          requestMicrophonePermission();
          break;
        case 'network':
          transcriptEl.textContent = 'Network error. Speech recognition requires internet.';
          statusEl.textContent = 'Please check your internet connection.';
          break;
        default:
          transcriptEl.textContent = `Error: ${event.error}. Please try again.`;
          statusEl.textContent = 'Ready to try again.';
      }
    };

    // Auto-submit after a final result (debounced)
    recognition.onresult = (event) => {
      let interimTranscript = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const transcript = event.results[i][0].transcript;
        if (event.results[i].isFinal) {
          finalTranscript += transcript + ' ';
          transcriptEl.textContent = `You said: ${finalTranscript.trim()}`;
          // Clear previous debounce and set a short delay before submitting
          if (finalizeTimer) clearTimeout(finalizeTimer);
          finalizeTimer = setTimeout(() => {
            try { recognition.stop(); } catch {}
            // process after stop; if onend triggers first, the once-guard prevents double submit
            try { /* fallthrough to onend */ } catch {}
          }, 600);
          if (recognitionTimeout) {
            clearTimeout(recognitionTimeout);
            recognitionTimeout = null;
          }
        } else {
          interimTranscript += transcript;
        }
      }
      if (interimTranscript && !finalTranscript) {
        transcriptEl.textContent = `Hearing: ${interimTranscript}`;
        statusEl.textContent = 'Keep speaking...';
      }
    };

    // Handle when sound starts being detected
    recognition.onsoundstart = () => {
      console.log('Sound detected');
      statusEl.textContent = 'Sound detected... Keep speaking';
    };

    // Handle when speech starts being detected
    recognition.onspeechstart = () => {
      console.log('Speech detected');
      statusEl.textContent = 'Speech detected... Processing';
    };

    return recognition;
    
  } catch (error) {
    console.error('Failed to initialize speech recognition:', error);
    statusEl.textContent = 'Speech recognition initialization failed. Please type your questions.';
    micButton.disabled = true;
    return null;
  }
}

// Request microphone permission explicitly
async function requestMicrophonePermission() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    // Permission granted, stop the stream as we don't need it now
    stream.getTracks().forEach(track => track.stop());
    console.log('Microphone permission granted');
    return true;
  } catch (error) {
    console.error('Microphone permission denied:', error);
    alert('Microphone access is required for speech recognition. Please allow microphone access in your browser settings and refresh the page.');
    return false;
  }
}

// Test microphone with visual feedback
async function testMicrophone() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ 
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      } 
    });
    
    const audioContext = new (window.AudioContext || window.webkitAudioContext)();
    const analyser = audioContext.createAnalyser();
    const microphone = audioContext.createMediaStreamSource(stream);
    const dataArray = new Uint8Array(analyser.frequencyBinCount);
    
    microphone.connect(analyser);
    
    // Check audio levels
    let checkCount = 0;
    const checkInterval = setInterval(() => {
      analyser.getByteFrequencyData(dataArray);
      const average = dataArray.reduce((a, b) => a + b) / dataArray.length;
      
      if (average > 10) {
        console.log('Microphone is working, audio level:', average);
        statusEl.textContent = 'Microphone working! Click to start listening.';
      }
      
      checkCount++;
      if (checkCount > 20) {  // Check for 2 seconds
        clearInterval(checkInterval);
        stream.getTracks().forEach(track => track.stop());
        audioContext.close();
      }
    }, 100);
    
    return true;
  } catch (error) {
    console.error('Microphone test failed:', error);
    return false;
  }
}

// Toggle speech recognition with better error handling
async function toggleListening() {
  if (!recognition) {
    recognition = initSpeechRecognition();
    if (!recognition) {
      alert('Speech recognition is not available. Please type your question instead.');
      return;
    }
  }

  if (isListening) {
    recognition.stop();
    statusEl.textContent = 'Stopped listening';
  } else {
    // First check microphone permission
    const hasPermission = await requestMicrophonePermission();
    if (!hasPermission) {
      return;
    }
    
    try {
      // Test microphone before starting
      statusEl.textContent = 'Testing microphone...';
      await testMicrophone();
      
      // Start recognition
      recognition.start();
      console.log('Starting speech recognition...');
    } catch (error) {
      console.error('Failed to start recognition:', error);
      
      // If it fails because it's already started, stop and restart
      if (error.message && error.message.includes('already started')) {
        recognition.stop();
        setTimeout(() => {
          recognition.start();
        }, 100);
      } else {
        statusEl.textContent = 'Could not start speech recognition. Error: ' + error.message;
      }
    }
  }
}

// Text-to-speech with better voice selection
function speakResponse(text) {
  if (!window.speechSynthesis) {
    console.warn('Text-to-speech not supported');
    return;
  }
  
  // Cancel any ongoing speech
  speechSynthesis.cancel();
  
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.rate = 0.8; // slightly slower for easier listening
  utterance.pitch = 1.0;
  utterance.volume = 1.0;
  
  // Try to find a good English voice
  const voices = speechSynthesis.getVoices();
  const preferredVoices = voices.filter(voice => 
    voice.lang.startsWith('en') && 
    (voice.name.includes('Google') || voice.name.includes('Microsoft'))
  );
  
  if (preferredVoices.length > 0) {
    utterance.voice = preferredVoices[0];
  } else if (voices.length > 0) {
    utterance.voice = voices.find(v => v.lang.startsWith('en')) || voices[0];
  }
  
  utterance.onerror = (event) => {
    console.error('Speech synthesis error:', event);
  };
  // Auto-continue conversation: after speaking, listen again
  utterance.onend = () => {
    // slight delay to avoid overlap
    setTimeout(() => {
      if (!isRecording) {
        try { startRecording(); } catch (e) { console.warn('Auto-listen failed:', e); }
      }
    }, 250);
  };
  
  speechSynthesis.speak(utterance);
}

// Send query to Claude API
async function askClaude(question) {
  try {
    const response = await fetch('/api/claude', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question })
    });

    if (!response.ok) {
      throw new Error(`Server error: ${response.status}`);
    }

    const data = await response.json();
    return data.answer || '• Unable to process request\n• Please try again';
    
  } catch (error) {
    console.error('Claude API error:', error);
    
    // Provide a helpful fallback response
    return `• Service temporarily unavailable
- Error: ${error.message}
- Please try again or type your question`;
  }
}

// Handle user queries
async function handleQuery(inputText) {
  const question = (inputText || '').trim();
  
  if (!question) {
    statusEl.textContent = 'Please say or type a question.';
    return;
  }

  console.log('Processing query:', question);
  appendChat('user', question);
  statusEl.textContent = 'Processing your question...';
  responseEl.textContent = 'Thinking...';
  lastQuestion = question;

  // Get response from Claude
  const answer = await askClaude(question);
  
  // Display response
  responseEl.textContent = answer;
  appendChat('assistant', answer);
  
  // Speak the response
  speakResponse(answer);
  
  statusEl.textContent = 'Ready for next question';
}

// Event listeners (use MediaRecorder path wired to Deepgram)
micButton.addEventListener('click', () => {
  if (isRecording) {
    stopRecording();
  } else {
    startRecording();
  }
});

// Toggle text input visibility (audio-first UX)
toggleTextButton?.addEventListener('click', () => {
  const hidden = textInput.classList.toggle('hidden');
  askButton.classList.toggle('hidden');
  toggleTextButton.textContent = hidden ? 'Type' : 'Hide';
});

// Best suggestion handler
bestButton?.addEventListener('click', async () => {
  try {
    const q = lastQuestion || transcriptEl.textContent.replace(/^You said:\s*/, '').trim();
    if (!q) {
      showToast('No topic yet. Speak or type first.', 'error');
      return;
    }
    bestSuggestionEl.textContent = 'Fetching best suggestion...';
    const res = await fetch('/api/claude/best', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question: q })
    });
    const data = await res.json();
    if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
    bestSuggestionEl.textContent = data.answer || 'No suggestion available.';
  } catch (e) {
    console.error('Best suggestion error:', e);
    bestSuggestionEl.textContent = 'Failed to fetch suggestion.';
    showToast('Best suggestion failed', 'error');
  }
});

// Reminders
async function refreshReminders() {
  const res = await fetch('/api/reminders');
  const data = await res.json();
  const items = data.items || [];
  if (!remindersListEl) return;
  remindersListEl.innerHTML = '';
  if (!items.length) {
    const li = document.createElement('li');
    li.textContent = 'No reminders.';
    remindersListEl.appendChild(li);
    return;
  }
  for (const r of items) {
    const li = document.createElement('li');
    li.style.marginBottom = '6px';
    const dt = r.when ? ` — ${r.when}` : '';
    li.innerHTML = `<span>${escapeHtml(r.text)}${dt}</span> <button data-id="${r.id}" class="rem-del">Remove</button>`;
    remindersListEl.appendChild(li);
  }
}

function escapeHtml(s='') { return s.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

addReminderButton?.addEventListener('click', async () => {
  const text = (reminderTextEl?.value || '').trim();
  const when = reminderWhenEl?.value || '';
  if (!text) { showToast('Enter a reminder', 'error'); return; }
  try {
    const res = await fetch('/api/reminders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, when }) });
    const data = await res.json();
    if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
    reminderTextEl.value = '';
    reminderWhenEl.value = '';
    await refreshReminders();
    showToast('Reminder added', 'success');
  } catch (e) {
    console.error('Add reminder error:', e);
    showToast('Failed to add reminder', 'error');
  }
});

remindersListEl?.addEventListener('click', async (e) => {
  const btn = e.target.closest('.rem-del');
  if (!btn) return;
  const id = btn.getAttribute('data-id');
  try {
    const res = await fetch(`/api/reminders/${id}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
    await refreshReminders();
    showToast('Reminder removed', 'success');
  } catch (err) {
    console.error('Remove reminder error:', err);
    showToast('Failed to remove reminder', 'error');
  }
});

// SOS history
async function refreshSosHistory() {
  const res = await fetch('/api/sos/history');
  const data = await res.json();
  const items = data.items || [];
  if (!sosHistoryListEl) return;
  sosHistoryListEl.innerHTML = '';
  if (!items.length) {
    const li = document.createElement('li');
    li.textContent = 'No SOS events yet.';
    sosHistoryListEl.appendChild(li);
    return;
  }
  for (const h of items) {
    const li = document.createElement('li');
    li.style.marginBottom = '6px';
    li.textContent = `${h.at} — ${h.type.toUpperCase()} to ${h.to}: ${h.message}`;
    sosHistoryListEl.appendChild(li);
  }
}

// SOS trigger
async function sendSOS({ to, message, type } = {}) {
  try {
    statusEl.textContent = 'Sending SOS...';
    if (sosButton) { sosButton.disabled = true; sosButton.textContent = 'Sending…'; }
    const res = await fetch('/api/sos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to, message, type })
    });
    const data = await res.json();
    if (!res.ok || data.error) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    responseEl.textContent = `• SOS ${data.type} sent\n• SID: ${data.sid}`;
    statusEl.textContent = 'SOS sent';
    showToast('SOS sent successfully', 'success');
    await refreshSosHistory();
  } catch (e) {
    console.error('SOS error:', e);
    responseEl.textContent = '• Failed to send SOS\n• Check server logs and Twilio config';
    statusEl.textContent = 'SOS failed';
    showToast('Failed to send SOS. Check server logs and Twilio config.', 'error');
  } finally {
    if (sosButton) { sosButton.disabled = false; sosButton.textContent = 'SOS'; }
  }
}
sosButton?.addEventListener('click', async () => {
  const confirmSend = window.confirm('Send emergency SOS now?');
  if (!confirmSend) return;
  await sendSOS(); // uses server default TWILIO_TO
});

// Toast notifications
function showToast(message, type = 'info') {
  const toast = document.getElementById('toast');
  if (!toast) return;
  toast.textContent = message;
  toast.style.display = 'block';
  toast.style.background = type === 'success' ? 'rgba(0,180,80,.9)' : type === 'error' ? 'rgba(200,0,0,.9)' : 'rgba(0,0,0,.75)';
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => { toast.style.display = 'none'; }, 3000);
}

askButton.addEventListener('click', () => {
  const question = textInput.value.trim();
  if (question) {
    transcriptEl.textContent = `You typed: ${question}`;
    handleQuery(question);
    textInput.value = '';
  }
});

textInput.addEventListener('keypress', (e) => {
  if (e.key === 'Enter') {
    const question = textInput.value.trim();
    if (question) {
      transcriptEl.textContent = `You typed: ${question}`;
      handleQuery(question);
      textInput.value = '';
    }
  }
});

// Initialize on page load
window.addEventListener('DOMContentLoaded', async () => {
  console.log('Initializing Medical AI Assistant...');
  
  // Initialize speech recognition
  recognition = initSpeechRecognition();
  
  // Load TTS voices
  if (speechSynthesis.onvoiceschanged !== undefined) {
    speechSynthesis.onvoiceschanged = () => {
      const voices = speechSynthesis.getVoices();
      console.log(`Loaded ${voices.length} TTS voices`);
    };
  }
  
  // Request microphone permission proactively
  statusEl.textContent = 'Checking microphone access...';
  const hasPermission = await requestMicrophonePermission();
  
  if (hasPermission) {
    statusEl.textContent = 'Ready! Click microphone or type a question.';
    // Test microphone in background
    testMicrophone();
  } else {
    statusEl.textContent = 'Microphone access denied. You can still type questions.';
  }
  
  // Health check
  fetch('/api/health')
    .then(res => res.json())
    .then(data => {
      console.log('System health check:', data);
      // Twilio readiness -> enable/disable SOS button
      try {
        const twilioReady = !!data?.apis?.twilio;
        if (sosButton) {
          sosButton.disabled = !twilioReady;
          sosButton.title = twilioReady ? 'Send emergency SOS' : 'SOS not configured';
        }
      } catch {}
    })
    .catch(err => {
      console.error('Health check failed:', err);
      statusEl.textContent = 'Server connection issue. Please refresh the page.';
    });

  // Load initial data for new panels
  try { await refreshSosHistory(); } catch {}
  try { await refreshReminders(); } catch {}
});

// Add diagnostic function for testing
window.testSpeechRecognition = function() {
  console.log('Testing speech recognition...');
  console.log('Recognition object:', recognition);
  console.log('Is listening:', isListening);
  console.log('Browser:', navigator.userAgent);
  
  if (recognition) {
    console.log('Starting test...');
    recognition.start();
    setTimeout(() => {
      console.log('Stopping test...');
      recognition.stop();
    }, 5000);
  }
};
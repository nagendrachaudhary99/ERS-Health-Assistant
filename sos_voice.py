import argparse
import os
import sys
import time
from typing import Optional

# Load environment variables from a local .env file if present
try:
    from dotenv import load_dotenv  # type: ignore
    load_dotenv()
except Exception:
    # python-dotenv is optional; proceed if not installed
    pass

try:
    from twilio.rest import Client
except Exception as e:
    Client = None  # type: ignore

# Optional voice dependencies
try:
    import speech_recognition as sr
except Exception:
    sr = None  # type: ignore

DEFAULT_MSG = "MindSOS: I need help. Please call me now."
TRIGGERS = {"get help", "sos", "help", "emergency", "hilfe", "notfall"}
COOLDOWN_SEC = 30
last_sent = 0.0


def get_twilio_client() -> Optional[Client]:
    sid = os.getenv("TWILIO_ACCOUNT_SID")
    tok = os.getenv("TWILIO_AUTH_TOKEN")
    if Client is None:
        print("❌ Twilio SDK not installed. Install with: pip install twilio", flush=True)
        return None
    if not sid or not tok:
        missing = []
        if not sid:
            missing.append("TWILIO_ACCOUNT_SID")
        if not tok:
            missing.append("TWILIO_AUTH_TOKEN")
        print(
            "❌ Twilio not configured. Missing env vars: " + ", ".join(missing) +
            ". Set them or add to your .env file.",
            flush=True,
        )
        return None
    return Client(sid, tok)


def send_sms(text: str, to: str, from_: str) -> bool:
    client = get_twilio_client()
    if not client:
        print("❌ Twilio not configured. Set TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN in environment.", flush=True)
        return False
    try:
        m = client.messages.create(body=text, from_=from_, to=to)
        print("✅ SMS sent. SID:", m.sid, flush=True)
        return True
    except Exception as e:
        print("❌ Twilio error:", e, flush=True)
        return False


def should_trigger(text: str) -> bool:
    t = text.lower()
    return any(kw in t.split() or kw in t for kw in TRIGGERS)


def list_mics():
    if sr is None:
        print("❌ speech_recognition is not installed. Install with: pip install SpeechRecognition", flush=True)
        return
    names = sr.Microphone.list_microphone_names()
    for i, n in enumerate(names):
        print(f"[{i}] {n}")
    if not names:
        print("❌ No microphones found.")


def main():
    parser = argparse.ArgumentParser(description="Optional SOS helper (Python)")
    parser.add_argument("--list-mics", action="store_true", help="List input devices and exit")
    parser.add_argument("--device", type=int, default=None, help="Microphone device index")
    parser.add_argument("--text", type=str, default=None, help="Send text immediately (no voice)")
    parser.add_argument("--to", type=str, default=os.getenv("TWILIO_TO"), help="Destination phone")
    parser.add_argument("--from", dest="from_", type=str, default=os.getenv("TWILIO_FROM"), help="From phone (Twilio)")
    parser.add_argument("--debug", action="store_true", help="Verbose logging")
    args = parser.parse_args()

    if args.list_mics:
        list_mics()
        return

    if args.text:
        msg = args.text if not should_trigger(args.text) else DEFAULT_MSG
        if not args.to or not args.from_:
            print("❌ Missing --to/--from or TWILIO_TO/TWILIO_FROM.")
            sys.exit(1)
        ok = send_sms(msg, to=args.to, from_=args.from_)
        sys.exit(0 if ok else 2)

    # Voice mode (optional)
    if sr is None:
        print("❌ Voice mode requires SpeechRecognition. Install with: pip install SpeechRecognition")
        sys.exit(1)
    if not args.to or not args.from_:
        print("❌ Missing --to/--from or TWILIO_TO/TWILIO_FROM.")
        sys.exit(1)

    try:
        mic = sr.Microphone(device_index=args.device)
    except Exception as e:
        print("❌ Microphone init failed:", e)
        print("→ Try: python sos_voice.py --list-mics  and pick with  --device <index>")
        return

    rec = sr.Recognizer()
    print("🎤 Voice SOS ready.", flush=True)
    print("Say: 'get help' / 'SOS' / 'Hilfe' / 'Notfall'  (Ctrl+C to quit)", flush=True)

    with mic as source:
        print("⏳ Calibrating mic…", flush=True)
        rec.adjust_for_ambient_noise(source, duration=1.0)
        print(f"ℹ️ Energy threshold: {rec.energy_threshold:.1f}", flush=True)

    global last_sent
    while True:
        try:
            with mic as source:
                if args.debug:
                    print("🎧 Listening…", flush=True)
                audio = rec.listen(source, timeout=5, phrase_time_limit=4)

            text = None
            for lang in ("en-US", "de-DE"):
                try:
                    t = rec.recognize_google(audio, language=lang)
                    if t:
                        text = t
                        print(f"🗣 ({lang}) {text}", flush=True)
                        break
                except sr.UnknownValueError:
                    continue
                except sr.RequestError as e:
                    print("⚠️ STT Request error:", e, flush=True)
                    break

            if not text:
                if args.debug:
                    print("…no speech recognized.", flush=True)
                continue

            if should_trigger(text):
                now = time.time()
                if now - last_sent < COOLDOWN_SEC:
                    left = int(COOLDOWN_SEC - (now - last_sent))
                    print(f"⏳ Trigger heard, cooldown {left}s.", flush=True)
                else:
                    print("⚠️ SOS TRIGGERED (voice)", flush=True)
                    send_sms(DEFAULT_MSG, to=args.to, from_=args.from_)
                    last_sent = now
            else:
                if args.debug:
                    print("ℹ️ No trigger word.", flush=True)

        except KeyboardInterrupt:
            print("\n👋 Exiting.", flush=True)
            break
        except sr.WaitTimeoutError:
            if args.debug:
                print("⌛ Timeout waiting for speech.", flush=True)
            continue
        except Exception as e:
            print("⚠️ Loop error:", e, flush=True)
            time.sleep(0.5)


if __name__ == "__main__":
    main()

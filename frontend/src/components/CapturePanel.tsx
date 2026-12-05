import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, AudioLines, Check, Headphones, LoaderCircle, Mic, ShieldCheck, Square, Wifi } from 'lucide-react';
import { apiFetch, audioSocketUrl } from '../services/api';

type CaptureStatus = 'ready' | 'requesting' | 'connecting' | 'recording' | 'processing' | 'completed' | 'failed';
type ProcessingPhase = 'transcription' | 'speaker_labels' | 'analysis' | 'saving' | '';
type TranscriptSegment = { start: number; end: number; speaker?: string | null; text: string };

export default function CapturePanel({ backendOnline, onMeetingComplete }: { backendOnline: boolean; onMeetingComplete?: () => Promise<void> }) {
  const [meetingTitle, setMeetingTitle] = useState('');
  const [status, setStatus] = useState<CaptureStatus>('ready');
  const [processingPhase, setProcessingPhase] = useState<ProcessingPhase>('');
  const [transcript, setTranscript] = useState('');
  const [summary, setSummary] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [seconds, setSeconds] = useState(0);
  const [consent, setConsent] = useState(false);
  const socketRef = useRef<WebSocket | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamsRef = useRef<MediaStream[]>([]);
  const audioContextRef = useRef<AudioContext | null>(null);
  const dataQueueRef = useRef<Promise<void>>(Promise.resolve());
  const terminalRef = useRef(false);
  const statusRef = useRef<CaptureStatus>('ready');
  const recordingStartedAtRef = useRef(0);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  useEffect(() => {
    if (status !== 'recording') return;
    const interval = window.setInterval(() => setSeconds(Math.floor((Date.now() - recordingStartedAtRef.current) / 1000)), 500);
    return () => window.clearInterval(interval);
  }, [status, seconds]);

  useEffect(() => () => {
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    cleanupAudio();
    const socket = socketRef.current;
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
  }, []);

  function cleanupAudio() {
    streamsRef.current.forEach((stream) => stream.getTracks().forEach((track) => track.stop()));
    streamsRef.current = [];
    if (audioContextRef.current && audioContextRef.current.state !== 'closed') void audioContextRef.current.close();
    audioContextRef.current = null;
  }

  function fail(message: string) {
    if (terminalRef.current) return;
    terminalRef.current = true;
    setStatus('failed');
    setError(message);
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recorder.onstop = null;
      recorder.stop();
    }
    cleanupAudio();
  }

  async function startMeeting() {
    if (!meetingTitle.trim() || status === 'requesting' || status === 'connecting' || status === 'recording' || status === 'processing') return;
    if (!consent) { setError('Confirm you have permission to record before starting.'); return; }
    if (!backendOnline) { setError('The backend is offline. Start it, then try again.'); return; }
    if (!navigator.mediaDevices || typeof MediaRecorder === 'undefined') {
      setError('Audio capture is not supported here. Try a current version of Chrome or Edge.');
      return;
    }

    setError('');
    setNotice('');
    setProcessingPhase('');
    setTranscript('');
    setSummary('');
    setSeconds(0);
    terminalRef.current = false;
    setStatus('requesting');
    let meetingId = '';
    try {
      // Request both sources in the click handler so browsers can show their permission prompts.
      let tab: MediaStream;
      try {
        tab = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      } catch {
        throw new Error('Tab sharing was cancelled or unavailable. Share the meeting tab and enable “Share tab audio”.');
      }
      streamsRef.current.push(tab);
      if (!tab.getAudioTracks().length) throw new Error('No tab audio was shared. Select a browser tab and enable “Share tab audio”.');

      let microphone: MediaStream;
      try {
        microphone = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
      } catch (reason) {
        throw new Error(reason instanceof DOMException && reason.name === 'NotAllowedError'
          ? 'Microphone permission was denied. Allow microphone access and try again.'
          : 'Microphone access is unavailable. Check your input device.');
      }
      streamsRef.current.push(microphone);

      const response = await apiFetch('/api/meetings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: meetingTitle.trim() }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { detail?: string };
        throw new Error(body.detail || 'Could not create the meeting. Check your account and backend.');
      }
      const meeting = await response.json() as { id: string };
      meetingId = meeting.id;

      const socket = new WebSocket(audioSocketUrl(meetingId));
      socketRef.current = socket;
      setStatus('connecting');
      socket.onmessage = (event) => {
        try {
          const message = JSON.parse(event.data) as {
            type: string; status?: CaptureStatus; segment?: TranscriptSegment; transcript?: string;
            phase?: ProcessingPhase; analysis?: { summary?: string }; message?: string;
          };
          if (message.type === 'status' && message.status) {
            setStatus(message.status);
            if (message.phase) setProcessingPhase(message.phase);
          }
          if (message.type === 'transcript' && message.segment?.text) {
            const segment = message.segment;
            setTranscript((current) => `${current}${current ? '\n' : ''}[${Number(segment.start).toFixed(1)}s] ${segment.speaker ? `${segment.speaker}: ` : ''}${segment.text}`);
          }
          if (message.type === 'notice') setNotice(message.message || 'Transcription is taking longer than expected.');
          if (message.type === 'complete') {
            terminalRef.current = true;
            setStatus(message.status || 'completed');
            setProcessingPhase('');
            setTranscript(message.transcript || '');
            setSummary(message.analysis?.summary || '');
            setNotice(message.message || 'Meeting transcript and results have been saved.');
            cleanupAudio();
            void onMeetingComplete?.().catch(() => undefined);
          }
          if (message.type === 'error') fail(message.message || 'The backend could not finish this recording.');
        } catch {
          fail('The backend sent an unreadable response. Check its terminal for details.');
        }
      };
      const socketReady = new Promise<void>((resolve, reject) => {
        socket.onopen = () => resolve();
        socket.onerror = () => reject(new Error('Audio connection failed. Check that the backend is running.'));
        socket.onclose = () => {
          if (!terminalRef.current && statusRef.current !== 'processing') fail('The audio connection ended unexpectedly. The backend will process audio received so far; check meeting history for the result.');
        };
      });
      await socketReady;
      socket.send(JSON.stringify({ type: 'start' }));

      const context = new AudioContext();
      audioContextRef.current = context;
      const destination = context.createMediaStreamDestination();
      for (const stream of [microphone, tab]) {
        context.createMediaStreamSource(stream).connect(destination);
      }
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
      const recorder = new MediaRecorder(destination.stream, { mimeType });
      recorderRef.current = recorder;
      dataQueueRef.current = Promise.resolve();
      recorder.ondataavailable = (event) => {
        if (!event.data.size || terminalRef.current) return;
        dataQueueRef.current = dataQueueRef.current.then(async () => {
          const bytes = await event.data.arrayBuffer();
          if (socket.readyState !== WebSocket.OPEN) throw new Error('Audio connection closed before all audio was sent.');
          socket.send(bytes);
        }).catch(() => fail('Audio could not be sent to the backend. The recording has stopped.'));
      };
      recorder.start(3000);
      recordingStartedAtRef.current = Date.now();
      setStatus('recording');
      tab.getVideoTracks().forEach((track) => track.addEventListener('ended', () => stopMeeting()));
    } catch (reason) {
      cleanupAudio();
      const socket = socketRef.current;
      if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
      if (meetingId) void apiFetch(`/api/meetings/${encodeURIComponent(meetingId)}`, { method: 'DELETE' }).catch(() => undefined);
      setStatus('failed');
      setError(reason instanceof Error ? reason.message : 'Could not start the meeting.');
    }
  }

  function stopMeeting() {
    if (statusRef.current !== 'recording') return;
    setStatus('processing');
    setError('');
    const socket = socketRef.current;
    const recorder = recorderRef.current;
    const finish = async () => {
      try {
        await dataQueueRef.current;
        if (!socket || socket.readyState !== WebSocket.OPEN) throw new Error('Audio connection closed before the final audio chunk was sent.');
        socket.send(JSON.stringify({ type: 'stop' }));
      } catch {
        fail('Could not finish sending audio to the backend. Check the backend terminal and meeting history.');
      }
    };
    if (recorder && recorder.state !== 'inactive') {
      recorder.onstop = () => { cleanupAudio(); void finish(); };
      recorder.stop();
    } else {
      cleanupAudio();
      void finish();
    }
  }

  const active = status === 'requesting' || status === 'connecting' || status === 'recording' || status === 'processing';
  const clock = `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`;

  return (
    <section className="capture-simple">
      <div className="capture-main-card">
        <label className="meeting-title-input">Meeting title<input value={meetingTitle} onChange={(event) => setMeetingTitle(event.target.value)} placeholder="Weekly planning" disabled={active} /></label>
        <label className="capture-consent"><input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} disabled={active} /><span>Participants have agreed to recording.</span></label>
        <p className="capture-tip"><Headphones size={14} />Headphones recommended to reduce echo</p>

        <div className="capture-source-cards">
          <SourceStatus icon={<Headphones size={16} />} label="Meeting tab" detail={active ? 'Shared tab audio' : 'Capture audio from the meeting tab'} active={active} />
          <SourceStatus icon={<Mic size={16} />} label="Microphone" detail={active ? 'Microphone audio' : 'Capture your microphone'} active={active} />
        </div>

        {status === 'recording' && <div className="capture-live-state"><span><i /> Recording · transcript preview after 30 seconds · {clock}</span><Wifi size={14} /></div>}
        {status === 'processing' && <p className="capture-feedback"><LoaderCircle size={14} className="spin" /> {processingPhase === 'transcription' ? 'Transcribing the full recording…' : processingPhase === 'speaker_labels' ? 'Adding speaker labels…' : processingPhase === 'analysis' ? 'Generating summary and action items…' : processingPhase === 'saving' ? 'Saving meeting results…' : 'Finalizing meeting…'}</p>}
        {error && <p className="capture-feedback error" role="alert">{error}</p>}
        {notice && <p className="capture-feedback success" role="status">{notice}</p>}

        <div className="capture-actions">
          <span className="capture-save-status">{status === 'completed' ? <><Check size={14} /> Meeting saved</> : status === 'failed' ? 'Recording stopped' : ''}</span>
          {status === 'recording'
            ? <button className="primary-button" onClick={stopMeeting}><Square size={13} fill="currentColor" /> Stop and process</button>
            : <button className="primary-button" disabled={!backendOnline || active || !meetingTitle.trim()} onClick={() => void startMeeting()}>
              {active ? <><LoaderCircle size={14} className="spin" /> {status === 'processing' ? 'Processing…' : 'Starting…'}</> : <><AudioLines size={14} /> Start meeting <ArrowRight size={14} /></>}
            </button>}
        </div>
        <p className="capture-api-note"><ShieldCheck size={14} />Audio is streamed to the local backend for transcription.</p>
      </div>

      {(transcript || summary) && <section className="capture-results" aria-live="polite">
        {summary && <div><h2>Summary</h2><p>{summary}</p></div>}
        <div><h2>Transcript</h2>{transcript ? <pre>{transcript}</pre> : <p>Transcription will appear here when detected.</p>}</div>
      </section>}
    </section>
  );
}

function SourceStatus({ icon, label, detail, active }: { icon: ReactNode; label: string; detail: string; active: boolean }) {
  return <article className={`capture-source-card ${active ? 'recording' : ''}`}>
    <div className="capture-source-title"><span className="capture-source-icon">{icon}</span><span><b>{label}</b><small>{detail}</small></span><span className={`source-status-dot ${active ? 'recording' : ''}`} /></div>
    <div className="capture-source-controls"><small>{active ? 'Connected' : 'Ready when you start'}</small></div>
  </article>;
}

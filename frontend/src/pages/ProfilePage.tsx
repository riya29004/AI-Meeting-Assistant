import { useEffect, useState, type FormEvent } from 'react';
import { Check, LoaderCircle, Mail, Phone, Save, UserRound } from 'lucide-react';
import { getProfile, updateProfile } from '../services/api';

export default function ProfilePage() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    getProfile().then((profile) => {
      if (!active) return;
      setName(profile.name || '');
      setEmail(profile.email || '');
      setPhone(profile.phone || '');
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : 'Could not load your profile.');
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, []);

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setNotice('');
    setSaving(true);
    try {
      const profile = await updateProfile({ name: name.trim(), phone: phone.trim() });
      setName(profile.name);
      setPhone(profile.phone || '');
      setNotice('Profile saved.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save your profile.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="profile-page" aria-label="Profile settings">
      <div className="profile-card">
        <div className="profile-card-heading">
          <span className="profile-icon"><UserRound size={19} /></span>
          <div><h2>Personal information</h2><p>Update the details shown on your MeetMind account.</p></div>
        </div>
        {error && <p className="profile-feedback error" role="alert">{error}</p>}
        {notice && <p className="profile-feedback success" role="status"><Check size={14} />{notice}</p>}
        <form className="profile-form" onSubmit={(event) => void saveProfile(event)}>
          <label><span><UserRound size={13} /> Name</span><input autoComplete="name" maxLength={120} required value={name} onChange={(event) => setName(event.target.value)} disabled={loading || saving} placeholder="Your name" /></label>
          <label><span><Mail size={13} /> Email</span><input type="email" autoComplete="email" value={email} disabled readOnly /><small>Your email is used to sign in and cannot be changed here.</small></label>
          <label><span><Phone size={13} /> Phone number <small>(optional)</small></span><input type="tel" autoComplete="tel" maxLength={40} value={phone} onChange={(event) => setPhone(event.target.value)} disabled={loading || saving} placeholder="Add a phone number (optional)" /></label>
          <div className="profile-actions"><button className="small-action-button" type="submit" disabled={loading || saving || !name.trim()}>{saving ? <LoaderCircle size={14} className="spin" /> : <Save size={14} />} Save profile</button></div>
        </form>
      </div>
    </section>
  );
}

import { useState } from "react";
import { Check, Moon, Palette, Sun, UserRound } from "lucide-react";
import type { User } from "./auth";

export function AccountSettings({ user, dark, onThemeChange }: { user: User; dark: boolean; onThemeChange: (dark: boolean) => void }) {
  const [changed, setChanged] = useState(false);
  return <div className="settings-page">
    <div className="page-heading"><div><h1>Settings</h1><p>Your account details and appearance preferences.</p></div></div>
    <section className="panel settings-section" aria-labelledby="account-heading">
      <div className="settings-section-heading"><span className="settings-section-icon" aria-hidden="true"><UserRound size={20} /></span>
        <div><h2 id="account-heading">Account</h2><p>The account you’re currently signed in with.</p></div>
      </div>
      <dl className="settings-account-details">
        <div><dt>Full name</dt><dd>{user.name}</dd></div>
        <div><dt>Email address</dt><dd>{user.email}</dd></div>
      </dl>
    </section>
    <section className="panel settings-section" aria-labelledby="appearance-heading">
      <div className="settings-section-heading"><span className="settings-section-icon" aria-hidden="true"><Palette size={20} /></span>
        <div><h2 id="appearance-heading">Appearance</h2><p>Choose the look that feels right for you.</p></div>
      </div>
      <div className="settings-theme-row">
        <div className="settings-theme-copy"><label htmlFor="theme-preference">Theme</label><p id="theme-description">Applies across CollabFlow and stays saved in this browser.</p></div>
        <select id="theme-preference" aria-describedby="theme-description" value={dark ? "dark" : "light"} onChange={event => {
          const nextDark = event.target.value === "dark";
          onThemeChange(nextDark);
          setChanged(true);
        }}><option value="light">Light</option><option value="dark">Dark</option></select>
      </div>
      <div className="settings-preview" aria-hidden="true">
        <span className="settings-preview-icon">{dark ? <Moon size={20} /> : <Sun size={20} />}</span>
        <div><strong>{dark ? "Dark" : "Light"} appearance</strong><span>{dark ? "Deep neutrals with soft violet accents." : "Clean surfaces with restrained violet accents."}</span></div>
        <div className="settings-preview-swatches"><i /><i /><i /></div>
      </div>
      <p className="settings-feedback" role="status">{changed && <><Check size={15} aria-hidden="true" />{dark ? "Dark" : "Light"} theme applied. Saved for this browser.</>}</p>
    </section>
  </div>;
}

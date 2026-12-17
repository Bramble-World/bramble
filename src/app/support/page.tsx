import type { Metadata } from 'next';
import Link from 'next/link';
import { LegalPage, Mail } from '@/components/legal/legal-page';

export const metadata: Metadata = {
  title: 'Support · Bramble',
  description: 'Get help with Bramble, or get in touch with us.',
};

/**
 * The support page the App Store listing links to. It says how to reach us and
 * answers what players ask most. Everything here repeats what the app and the
 * privacy policy already say; it collects nothing.
 */
export default function Support() {
  return (
    <LegalPage title="Support">
      <p>
        Need help with Bramble, or want to tell us something? Email <Mail /> and we&rsquo;ll get
        back to you. If it&rsquo;s about your account, write from the address you use for Bramble.
      </p>

      <h2>Signing in</h2>
      <p>
        You can sign in with Apple, with a code we email you, or with Face ID once you&rsquo;ve
        turned it on in Settings. If the code doesn&rsquo;t arrive, check your spam folder and that
        the address is spelled right, then ask for a new one. Use the same way of signing in each
        time, so you land in the same account.
      </p>

      <h2>Your battery</h2>
      <p>
        Each choice you make uses 5% of your battery, and it comes back 5% an hour. At 0% your story
        waits for you; nothing is lost. You can ask the app to remind you when it&rsquo;s charged.
      </p>

      <h2>Notifications</h2>
      <p>
        Bramble can tell you when someone in your story replies or your battery is back. Turn this
        on or off in the app&rsquo;s Settings, and check that notifications are allowed for Bramble
        in your iPhone&rsquo;s Settings.
      </p>

      <h2>Stories from ChatGPT</h2>
      <p>
        Making a story from your own life with ChatGPT is optional. Tap the camera on your desk,
        then tap the &ldquo;open in bramble&rdquo; link in ChatGPT&rsquo;s reply. Your story is
        written in the background and becomes your next one. If nothing happens, tap the link again
        from your iPhone with Bramble installed.
      </p>

      <h2>Reporting a story</h2>
      <p>
        Bramble&rsquo;s stories are written by AI, and sometimes one goes wrong. Tap the
        &ldquo;&hellip;&rdquo; at the top of a story and choose a reason to report it. We review
        every report.
      </p>

      <h2>Deleting your account</h2>
      <p>
        In the app, go to Settings and tap &ldquo;delete my account&rdquo;. It happens straight
        away. If you can&rsquo;t sign in or no longer have the app, email <Mail /> from the address
        you use for Bramble and we&rsquo;ll delete it within 30 days. Our{' '}
        <Link href="/privacy">Privacy Policy</Link> says exactly what is deleted.
      </p>

      <h2>Privacy and terms</h2>
      <p>
        Read our <Link href="/privacy">Privacy Policy</Link> and{' '}
        <Link href="/terms">Terms of Service</Link>.
      </p>
    </LegalPage>
  );
}

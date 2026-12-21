import type { Metadata } from 'next';
import Link from 'next/link';
import { LEGAL_ENTITY, LegalPage, Mail } from '@/components/legal/legal-page';

/**
 * Bramble's privacy policy.
 *
 * Every statement here is a claim about the code, and most of them are
 * enforced or tested somewhere: the transcript's 30-minute life and the "never
 * written to the database" rule (src/docs/invariants.md §1 and the scan in
 * import-runner.integration.test.ts), account deletion
 * (purge.integration.test.ts and account-deletion.routes.integration.test.ts), the analytics allow-lists (src/lib/analytics and
 * the Mac's Analytics.swift), and a guest's seven days, App Attest key and
 * per-address count (GUEST_LIFETIME_MS, guest-sweep.ts, attestation.ts,
 * ip-limit.ts, and guests.routes.integration.test.ts), and the last-life answers: checked before they
 * are kept, a flagged one never kept, moved on sign-up and deleted with the account (safety.ts,
 * reborn-answers.service.ts, guests.routes.integration.test.ts and purge.integration.test.ts), and story
 * reports: codes only, deleted with the account (reports.service.ts, reports.routes.integration.test.ts,
 * purge.integration.test.ts), and tab's balance and transactions: worked out from the story, the
 * player's own side only, deleted with the story or account (src/lib/phone/tab, tab.service.ts,
 * tab.integration.test.ts), and replies you type: moderated before they are kept, nothing kept when flagged
 * or unchecked, never logged or in analytics, a count of flags for 10 minutes, kept out of what crosses
 * to the other side of a story for two, deleted with the story or account (safety.ts, typed-reply.ts,
 * reply-flags.ts, quote-guard.ts, typed-replies.routes.integration.test.ts, purge.integration.test.ts and
 * reset-play.integration.test.ts), and who blocked the reader in a story: kept on the beat it
 * happened on, for that story only, never sent to an app or analytics, deleted with the story
 * (blocks.ts, blocks.integration.test.ts), and a dealt life: random parts from our own lists, only
 * those sent to OpenAI, the sheet, re-rolls, age, four bars and opening balance kept, guests too,
 * tier and counts only in analytics (src/lib/life/deal, deal.service.ts,
 * life-deal.routes.integration.test.ts), and what playing it keeps: fork picks as facts, people who
 * join (with a kind and a made-up age, cast-kind.ts), group names and members, outcome money (which can overdraw), last-seen life dates, a
 * count only in analytics (src/lib/life/forks.ts, joiners.ts, groups.ts, money.ts, fade.ts,
 * life-forks.routes.integration.test.ts), and with each outcome: who drifted, who became a partner
 * or an ex, and the kind of money it was; a typed reply may go to a group chat
 * (cast-facts.ts, tab/category.ts, life-fields.routes.integration.test.ts), and how it ends: stage turning points, cast deaths, the
 * rolled final age (never sent), the fatal decision kept on its beat (life_marks.fatal, the
 * server's roll alone, never a typed reply's), how the life ended and its page, past lives kept until the account
 * is deleted, two notifications only, codes and counts in analytics (src/lib/life/stage-end.ts,
 * life-end.ts, deaths.ts, ending.ts, life/ending.service.ts, push.sweep.ts,
 * life-endings.routes.integration.test.ts). The age question and the AI notice are the iPhone app's
 * (Onboarding/BeforeYouStart). Change the
 * behaviour and this page has to change with it, in the same PR.
 */
export const metadata: Metadata = {
  title: 'Privacy Policy · Bramble',
  description: 'What Bramble collects, why, who it shares it with, and how to delete it.',
};

export default function Privacy() {
  return (
    <LegalPage title="Privacy Policy" effective="December 18, 2026">
      <p>
        Bramble turns conversations you choose, or on iPhone the people you name, into interactive
        stories you can play. That means handling some of the most personal data there is, so this
        policy explains exactly what we collect, what we do with it, who else touches it, and how to
        have it deleted.
      </p>
      <p>
        Bramble is operated by {LEGAL_ENTITY} (&ldquo;Bramble&rdquo;, &ldquo;we&rdquo;,
        &ldquo;us&rdquo;). This policy covers the Bramble app for iPhone, the website at
        brambleworld.com, and what Bramble for Mac collected while it was in use: it ended on
        November 25, 2026. Questions go to <Mail />.
      </p>

      <h2>The short version</h2>
      <ul>
        <li>
          Bramble for Mac ended on November 25, 2026. Its last version reads nothing and sends
          nothing, and our servers no longer accept earlier versions. While it was in use, nothing
          left your Mac until you picked a conversation to send.
        </li>
        <li>
          A conversation you sent was encrypted, kept for at most 30 minutes while a story was
          written from it, and then deleted. Your messages were never saved in our database.
        </li>
        <li>
          Phone numbers and email addresses in that conversation were replaced with random codes on
          your Mac before it was sent.
        </li>
        <li>
          We keep the story: the characters, events and relationships an AI model wrote from your
          conversation, and the choices you make while playing.
        </li>
        <li>
          When someone in a story blocks you, we keep that with the story, so they stay gone for the
          rest of it. It is part of that story: deleted with it, never shared with anyone, and never
          in our analytics.
        </li>
        <li>
          We keep how each person in your stories feels about you, what they know about you and how
          central they are to your stories, as the AI model writes it from your choices, with your
          account. It is used to write your own stories and, in the app, to show only you how close
          each person you have met in your stories feels to you, what they will remember and which
          of them matter most in your stories, never anyone you haven&rsquo;t met yet. What they
          know about you is never shown, and none of it is shared with anyone else, including the
          other player in a story for two. Someone in two of your stories with the same name is
          treated as one person, unless their relationship to you clearly makes them different
          people (your sister and your coworker), or their pronouns differ; their relationship to
          you is then the one from the story you played most recently: what we keep about them is
          joined, and your later stories give them back their part rather than a new person of the
          same name. Someone from a story you asked ChatGPT for is only ever joined with someone
          from another story you asked ChatGPT for, never with someone we made up. Deleting your
          account deletes it.
        </li>
        <li>
          We also keep how your own character is doing across your stories (their mood and how well
          liked they are), as the AI model writes it from your choices, and a short line about how
          each finished story went for you. It is used to write and choose your stories and is shown
          only to you, in the app; it is never shared with anyone else, including the other player
          in a story for two. For stories you finished before we added this, we send their ending
          pages (titles, summaries and the choices that led there) to OpenAI once, to write your
          starting point and those lines. Deleting your account deletes it.
        </li>
        <li>
          We also keep a few facts about your character&rsquo;s life once your stories have settled
          them, as the AI model writes them from what happens in your stories, including stories
          made from what ChatGPT sent us: whether they&rsquo;re single, seeing someone or with
          someone (and who), where and with whom they live, and their school or work (which we tell
          the AI model to keep general, never the name of a school or employer). You never type them
          in. If a story made from what ChatGPT sent says who you&rsquo;re with, where you live or
          your school or work, that wins over what earlier stories said. They are used only to keep
          your later stories consistent with them, so they are sent to OpenAI as part of the story
          whenever it writes for your stories. Stories made from what ChatGPT sent are only ever
          given the facts set by other stories made from what ChatGPT sent, never those from your
          first (sample) story or our other stories. They aren&rsquo;t shown in the app, and
          aren&rsquo;t shared with anyone else: in a story for two, only what happens in the scenes
          you share reaches the other player, never these facts. For stories you finished before we
          added this, we send OpenAI their ending pages (titles, summaries and the key choices you
          made) and the names of the people you met in them, with what each is to you (your best
          friend, your mom), once, to work these facts out. Deleting your account deletes them.
        </li>
        <li>
          The people who matter most in your stories can come back in your later ones: when your
          next story is chosen, an AI model rewrites it so they play the parts that fit them, using
          how they feel about you and what they know about you. Which story comes next is chosen
          from that too, so someone things are unresolved with can get a story where they matter.
          That rewritten story, and the one line we show before it, are kept with your account, only
          ever played by you, and deleted with your account.
        </li>
        <li>
          On iPhone, once you have an account, you can sometimes type your own reply to a text or a
          message instead of picking one. We check it with OpenAI&rsquo;s moderation service first;
          if it&rsquo;s flagged, or can&rsquo;t be checked, we don&rsquo;t keep it. Otherwise it
          becomes part of your story, like a choice you picked.
        </li>
        <li>
          On iPhone you can play before signing up. What you enter and play then is kept for 7 days
          and deleted automatically unless you save it by signing up.
        </li>
        <li>
          Stories are written by an AI model from OpenAI. Before you start on iPhone, the app tells
          you what it sends to OpenAI and asks you to agree.
        </li>
        <li>
          If you connect Bramble in ChatGPT and ask it for a Bramble story, or tap a Bramble link
          ChatGPT writes you, we get something about your life and write stories from it that only
          you play. We delete what we got once the stories are written.
        </li>
        <li>We don&rsquo;t sell your data, and we don&rsquo;t use it for advertising.</li>
        <li>
          You can delete your account and everything in it from Settings in the iPhone app, or by
          emailing us.
        </li>
      </ul>

      <h2>What we collect, and why</h2>

      <h3>Your account</h3>
      <p>
        When you sign up we collect your email address and, if you use one, your password, or the
        details Apple shares when you use Sign in with Apple. If you add a passkey, it stays in your
        iCloud Keychain or password manager; Clerk keeps only its public key. Sign-in is run by our
        authentication provider, Clerk, which stores your password in hashed form; we never see it.
        We keep a copy of your email address with your account so we can recognise you and contact
        you about your account. Clerk also records sign-in activity, such as your device, browser
        and IP address, to keep your account secure.
      </p>

      <h3>Your pronouns</h3>
      <p>
        The app may ask for the pronouns you choose for yourself (he, she or they), so your stories
        refer to you the way you want. We keep them with your account, or with your guest account
        until you sign up. They are sent to OpenAI as part of the story so far, to write your
        stories, and are never sent to our analytics provider: analytics only records that you set
        them, and from which screen. You can change them at any time, and deleting your account
        deletes them.
      </p>

      <h3>Before you start (iPhone)</h3>
      <p>
        The first time you open Bramble on iPhone, it asks the year you were born, because Bramble
        is only for people 16 and older. The year isn&rsquo;t sent to us or kept: the app keeps only
        whether you&rsquo;re old enough, on your iPhone, so it doesn&rsquo;t ask again. The same
        screen tells you that what you type is sent to OpenAI to write your stories, and asks you to
        agree before anything is sent.
      </p>

      <h3>Playing before you sign up (iPhone)</h3>
      <p>
        On iPhone you can start a story without an account. When you do, we create a temporary guest
        account, known to us only by a random ID; it has no email address or password. We keep what
        you enter and play as a guest:
      </p>
      <ul>
        <li>the name you give the person in your story, and the pronouns you choose for them;</li>
        <li>
          who they are to you, from the options we offer (for example, an ex or a sibling); and
        </li>
        <li>the story, the scenes the AI model writes, and the choices you make.</li>
      </ul>
      <p>
        The name, the pronouns and the story so far are sent to our AI provider, OpenAI, to write
        each new scene. A guest account and everything in it is deleted automatically{' '}
        <strong>7 days</strong> after it was created, unless you save your story by signing up. When
        you sign up, the story becomes part of your new account; if you sign in to an account you
        already have, the story is added to it and the guest account is deleted.
      </p>
      <p>
        To limit how many guest accounts can be created, the app uses Apple&rsquo;s App Attest,
        which lets our server check that a request comes from a genuine copy of Bramble on a real
        Apple device. The app creates a key for this on your iPhone, and we keep that key&rsquo;s
        identifier with the guest account until you sign up or the guest account is deleted. It
        identifies that key, not you or your device, and we don&rsquo;t use your device&rsquo;s
        advertising identifier. We also count how many guest accounts are created from each IP
        address, and keep that count for an hour.
      </p>

      <h3>Questions about your last life (iPhone)</h3>
      <p>
        When you start on iPhone, the app may ask you up to three questions about your past: a
        choice you still wonder about, someone who changed the direction of your life (and who they
        were to you, such as a parent or an ex), and something you were about to do. Every question
        can be skipped. We ask you not to use real names, and we change details anyway (see below).
      </p>
      <p>
        When you answer, we first send your answer to OpenAI&rsquo;s moderation service to check
        whether it talks about self-harm, abuse or someone in danger. If it does, we don&rsquo;t
        keep it (and we delete any earlier answer you gave to that question): it won&rsquo;t become
        a story and no one else will see it, and the app points you to free helplines instead. If
        the check can&rsquo;t be run, we don&rsquo;t keep the answer either.
      </p>
      <p>
        Otherwise we keep your answer with your guest account, and with your account once you sign
        up. We&rsquo;ll use your answers to write stories that other Bramble players can play.
        Before anyone else sees such a story, the names, places, schools, employers and any other
        details that could identify you or anyone else are changed, and your own words are never
        shown as you wrote them. Your answers are sent to OpenAI to check them and to write those
        stories. They are never part of usage data or crash reports.
      </p>
      <p>
        Choosing &ldquo;i&rsquo;d rather not say&rdquo; on a question you&rsquo;d already answered
        deletes that answer. Deleting your account deletes your answers, and stories written from
        them are taken out of the stories other players are offered.
      </p>

      <h3>Bramble in ChatGPT</h3>
      <p>
        You can connect your Bramble account in ChatGPT and ask it to write you a Bramble story
        about your life, in ChatGPT or with the &ldquo;make a story with chatgpt&rdquo; button in
        the iPhone app, which opens ChatGPT with that request already sent. ChatGPT picks a real
        situation from what it knows about you and sends it to us straight away, without showing it
        to you first: asking for the story is your ok. It sends a description of the situation, up
        to three people in it (their first names, who they are to you, and a little about them), and
        optionally a line about you. We don&rsquo;t get your ChatGPT conversations or memory, only
        what ChatGPT sends in that request. You can ask ChatGPT what it sent, and delete the story
        (see below).
      </p>
      <p>
        You can also ask ChatGPT for a Bramble link without connecting: the &ldquo;make a story with
        chatgpt&rdquo; button in the app opens ChatGPT with that request, and ChatGPT replies with a
        link that holds up to eight situations from what it knows about you, each with the first
        names of the people in it and who they are to you. What ChatGPT put in the link is in the
        part after the &ldquo;#&rdquo;, which your browser never sends to our website. If the link
        opens our website instead of the app (inside ChatGPT&rsquo;s browser, say), the page reads
        that part only in your browser, to hand it to the app when you tap &ldquo;open in
        bramble&rdquo;. When you tap the link, the Bramble app opens and sends it to our server
        straight away, without showing it to you first: tapping it is your ok. We send it to OpenAI
        to sort it into the situations we can write stories from. That step leaves out anything
        about health (including sexual health), mental-health crises or self-harm, money or debt,
        legal trouble, addresses and other details that identify someone, school or work logistics,
        anything sexual, and anything too thin to make a story, whatever ChatGPT put in the link. We
        keep only the situations it picked, never the rest of what the link held, and each one then
        goes the way a story asked for in ChatGPT does, below. So that a link the app sends twice
        (if it lost the first answer) makes its stories only once, we keep a one-way fingerprint of
        the link and your account, which can&rsquo;t be turned back into what the link said, and
        what we answered, both for 30 minutes. You can make up to eight stories a day, however you
        ask.
      </p>
      <p>
        We first send it to OpenAI&rsquo;s moderation service; if it talks about self-harm, abuse or
        someone in danger, we don&rsquo;t keep it. Otherwise we send it to OpenAI to write the
        story, which then becomes your next story in the iPhone app; if you allow notifications, we
        tell you when it&rsquo;s ready. The people keep the names ChatGPT sent. The story is only
        ever yours: it isn&rsquo;t offered to anyone else. We delete what ChatGPT sent as soon as
        the story is written, or as soon as we decide we can&rsquo;t write one from it; after that,
        the story is the only copy. We also note when your account first connected. You can delete a
        story in ChatGPT (&ldquo;delete my bramble story&rdquo;), which removes it and the people it
        added from your account, except anyone who is also in another of your stories (including
        someone there with the same name, unless their relationship to you clearly makes them
        different people, whom we treat as the same person): they stay, with how they feel about
        you, what they know and how they text in your stories, until you delete those stories or
        your account. Any rewritten story waiting for you with them in it is deleted. You can also
        disconnect Bramble in ChatGPT&rsquo;s settings; a story made from a link is deleted with
        your account, or when you email us to delete it. What ChatGPT itself keeps is covered by
        OpenAI&rsquo;s own privacy policy, not this one.
      </p>

      <h3>Replies you type (iPhone)</h3>
      <p>
        When someone texts or messages you in a story, the iPhone app may let you type your own
        reply instead of picking one of the replies offered, up to 280 characters. This is only for
        accounts, including in your first story once you&rsquo;ve signed up; you can&rsquo;t type a
        reply before you sign up.
      </p>
      <p>
        When you send one, we first send just the words you typed to OpenAI&rsquo;s moderation
        service, without the story, your name or anything else about you, to check whether they talk
        about self-harm, or are sexual, hateful, threatening, graphically violent or about
        committing violent crimes. If they talk about self-harm, we don&rsquo;t keep them or send
        them on, and the app points you to free helplines. If they&rsquo;re flagged for anything
        else, we don&rsquo;t keep them either, and the app tells you the reply can&rsquo;t be sent.
        If the check can&rsquo;t be run, we don&rsquo;t keep them, and you can try again. In each
        case we keep nothing you typed. When a reply is flagged we start a count of your flagged
        replies (a number, not the words, and not why), which is deleted 10 minutes after the first
        one; if it reaches 5 before then, typing pauses until it&rsquo;s deleted.
      </p>
      <p>
        If the check passes, your reply is kept with your story as the choice you made in that
        scene: it shows in your texts or messages in the app, and it&rsquo;s sent to OpenAI as part
        of the story so far, to write what happens next, so later scenes, how people in the story
        feel about you, the ending and the line about how the story went for you can reflect what
        you said. We tell the AI model to treat your words as something you said in the story, never
        as instructions, and never to work out facts about your life from them. In a story for two,
        your typed replies are never passed on to the other player word for word: we tell the AI
        model not to pass them on, and hold back anything headed for their side that repeats a run
        of your words; what happened may still shape their side, in our model&rsquo;s words.
      </p>
      <p>
        Your words are never written to our logs and never sent to our analytics provider. Usage
        data records only whether a reply was sent, held back by the check (without saying why),
        couldn&rsquo;t be checked or couldn&rsquo;t be sent in that scene, roughly how long it was
        (in bands, such as 21 to 80 characters), whether it was a text or a message, and which scene
        of the story it was. The app also records when you start writing a reply and, if you leave
        it unsent, roughly how long it was (in the same bands) and whether you picked a reply
        instead. What you write stays in the app until you send it, and it&rsquo;s gone once you
        leave that scene. Our server logs count flagged replies by reason, without saying whose, and
        error and crash reports never carry your words. Deleting the story or your account deletes
        your replies.
      </p>

      <h3>Stories for two (iPhone)</h3>
      <p>
        You can invite someone to play a story with you. When you make an invite we store a
        six-letter code, the first name you typed for yourself, when you made it and when it expires
        (after 7 days). Anyone who opens the code, in the app or at our invite link, sees that first
        name and nothing else about you. If you open an invite before you have an account, the app
        keeps just the six-letter code (never a name) on your iPhone until you accept it, turn it
        down, the invite is no longer open, or 7 days pass, so it&rsquo;s still there after you sign
        up. When someone with an account accepts, we record who accepted and when, and they give the
        first name they want you to know them by. If your notifications are on, we send you one
        saying your friend said yes, which never says who. You each get your own side of the same
        story, in your own account: the other person is a character in it by the first name they
        gave. Neither of you can see the other&rsquo;s side, any of the other&rsquo;s other stories,
        or anything else in the other&rsquo;s account. Some of what you do in your side reaches
        theirs: when one of your choices is something their character would know about (you told
        them, texted them, showed them, or they were there), a short note of what happened is kept
        with their side, and their next beat opens with texts from your character about it, written
        by our story model (OpenAI) for their side. They see only that beat, never your words, your
        choices themselves or the rest of your side; what you keep to yourself stays in your side.
        Nothing you type crosses word for word, including replies you type in your side (see above):
        what happened can still reach their side, retold by our story model. You can&rsquo;t message
        each other. If you haven&rsquo;t played your side for 3 days, nothing new reaches it until
        you do. When something reaches their side while they&rsquo;re away, we may send them one
        notification saying their story for two moved, which never says who or what. If one of you
        deletes their account, the other&rsquo;s side stays theirs and carries on, with the
        character who was the person who left renamed to a made-up first name everywhere in it, so
        nothing in it is linked to them any more; anything of theirs that hadn&rsquo;t yet reached
        it is deleted.
      </p>

      <h3>Reporting a story</h3>
      <p>
        If you report a story in the app, we keep the reason you picked from our list, which story
        and which scene you reported, and when. There&rsquo;s no space to write anything; to tell us
        more, email us. Reports reach us as an alert that carries only the reason and a random ID.
        To decide what to do, someone on our team reads your copy of that story, the one you
        reported, including any replies you typed in it. If it came from the stories we offer other
        players, we may stop offering it. Your report is deleted with your account.
      </p>

      <h3>Bramble for Mac (ended November 25, 2026)</h3>
      <p>
        Bramble for Mac has ended. Its last version shows only that, with a link to the iPhone app:
        it reads none of your messages or contacts and sends nothing. Our servers no longer accept
        earlier versions, so they can&rsquo;t send anything either. Stories it made stay with your
        account (on iPhone too) until you delete them or your account. The rest of this section, and
        the two after it, describe what it did while it was in use.
      </p>

      <h3>Messages and contacts on your Mac</h3>
      <p>
        With the access you grant (Full Disk Access for Messages, and Contacts), Bramble reads your
        Messages history and contact names on your Mac to list your conversations and show who is in
        them. This stays on your Mac. Bramble also keeps a few things there for itself: a key used
        to create the random codes described below, and a list of which conversations you&rsquo;ve
        imported.
      </p>

      <h3>Conversations you choose to send</h3>
      <p>When you choose a conversation, Bramble sends us, for that conversation only:</p>
      <ul>
        <li>the text of each message and when it was sent;</li>
        <li>whether you sent it; and</li>
        <li>
          the name each person has in your Contacts (or, if they aren&rsquo;t in your Contacts or
          you haven&rsquo;t allowed access, a placeholder such as &ldquo;Unknown &middot;
          3fa2&rdquo; made from their random code).
        </li>
      </ul>
      <p>
        Before anything is sent, your Mac replaces phone numbers and email addresses with random
        codes, so these never reach us. Photos and other attachments are not sent.
      </p>
      <p>
        What we receive is encrypted in transit and stored encrypted (AES-256) in temporary storage
        for <strong>at most 30 minutes</strong>. Only the process that writes your story can read
        it. It sends the conversation to our AI provider, OpenAI, to write the story, and the
        conversation is deleted when that&rsquo;s done (or when the 30 minutes run out, whichever
        comes first). Your messages are never written to our database, and never to our logs.
      </p>

      <h3>Your stories</h3>
      <p>From each conversation, an AI model writes a story, and we keep that. It includes:</p>
      <ul>
        <li>
          characters based on the people in the conversation, with the names you have for them;
        </li>
        <li>descriptions of them and their relationships, written by the model;</li>
        <li>events, with the dates they happened, and recurring references;</li>
        <li>
          and as you play, the scenes the model writes, the choices you&rsquo;re offered and the
          ones you make, including replies you type yourself on iPhone (see &ldquo;Replies you type
          (iPhone)&rdquo;).
        </li>
      </ul>
      <p>
        Because stories are written from real conversations, they can describe real people and real
        things that happened, including sensitive things if your conversation was about them. The
        model writes them in its own words; it is instructed never to quote your messages. We also
        keep a one-way scrambled form of each person&rsquo;s random code, so the same person is
        recognised across your conversations without us knowing who they are. These stories are what
        Bramble is, so we keep them for as long as you have an account.
      </p>

      <h3>Your story phone&rsquo;s money (iPhone)</h3>
      <p>
        In some stories, the phone you play on has tab, a pretend bank app. It has an in-game
        balance, which starts the same for everyone (or, in a life you were dealt, from that
        life&rsquo;s made-up money background), and transactions the story writes: someone paying
        you back, a request, something you bought in the story. None of it is real money, and tab
        never asks for or holds any payment details. The balance and transactions are worked out
        from your stories and the choices you make in them, kept with them, and shown only to you:
        in a story for two, the other player never sees yours. Deleting a story deletes its
        transactions, and deleting your account deletes them all. Usage data about tab records only
        what kind of transaction a story wrote and whether you paid or declined a request, never an
        amount, a note or a name.
      </p>

      <h3>A life you&rsquo;re dealt (iPhone)</h3>
      <p>
        In a newer version of the iPhone app, Bramble deals you a made-up life to play: a character
        with a first name, a gender and pronouns, a hometown (a real place in the United States,
        used only as a setting), a family, a money background, something they&rsquo;re good at, a
        secret in the family, something they want, and a few made-up people around them. None of it
        is taken from you or from anything you&rsquo;ve told us: the parts are picked at random from
        lists we wrote, and an AI model (OpenAI) writes them up. To do that we send OpenAI only
        those random parts, never your name, your email or anything else about you. We keep the life
        you&rsquo;re shown, how many times you asked for a different one (up to two), and, once you
        start it, the character&rsquo;s age and four scores (happiness, health, money and
        reputation) and their pretend bank balance, which change as you play. This works before you
        sign up too, and is kept with your story in the same way; it moves to your account when you
        sign up. It is shown only to you. Usage data records only that a life was dealt, dealt again
        or started, how rare it was and how many times you had asked for another, never a name, a
        place or a word of it. Deleting your account deletes it all.
      </p>
      <p>
        Playing that life works like playing a story: each situation is written by an AI model
        (OpenAI) from the made-up life, what has happened in it so far and the choices you made, and
        the same is sent to work out what each choice led to. Everything written for a life is also
        checked by OpenAI&rsquo;s moderation service before we keep or show it, by the
        character&rsquo;s age. With each choice we keep how it turned out (a roll of the dice on our
        side, and a short line about what happened), which of the character&rsquo;s four scores
        moved, how the made-up people around them feel about them, the character&rsquo;s age and the
        date in their life, and a few facts the life has settled about the character (for example
        who they turned out to be into, from a choice you made). These are facts about a made-up
        character, not about you; we don&rsquo;t treat them as anything else and don&rsquo;t use
        them outside that life. Usage data records only that a situation was played in a life, how a
        choice turned out (one of four words) and which score moved which way, never a name, a place
        or a word of it.
      </p>
      <p>
        As a life goes on we also keep, with it: what you picked at its big decisions (for example
        which school the character went to), as facts about the made-up character that stay for the
        whole life; the made-up people who join the character&rsquo;s life along the way, with a
        first name, what they are to the character, what kind of person that is (for example family,
        a friend or someone from work) and their made-up age, which we use to keep romance in the
        story away from children and family; the group chats the life writes, with each chat&rsquo;s
        name and which of those made-up people are in it; what each choice did to the
        character&rsquo;s pretend bank balance, which can go a little below zero; and the date in
        the character&rsquo;s life when each of those people was last part of it, which we use to
        let them grow more distant as years of that life go by. With each choice&rsquo;s result we
        also keep which of those made-up people were part of that situation, which had grown
        distant, which of them became the character&rsquo;s partner or stopped being it, and what
        kind of pretend money it was (for example home, work or shopping), so the app can show them.
        A reply you type yourself can go to one of the life&rsquo;s group chats, and is kept,
        checked and sent to the AI model in the same way as any reply you type. The life&rsquo;s
        emails, money and calendar invites are dated in the character&rsquo;s life, not by your own
        calendar or time zone. All of it is made up, written by the AI model and checked in the same
        way, shown only to you, and deleted with your account. Usage data records only that a
        situation was a big decision and how many people joined, never which option you picked, a
        name, an amount or a word of it.
      </p>
      <p>
        A life has stages and an end, and we keep those too, with the life: which situation each
        stage turned on; if a risky choice went so badly that it ended the life, which situation
        that was (we decide that with a roll of our own, never from what an AI model wrote or from
        anything you typed); when one of the made-up people around the character dies (the
        character&rsquo;s age and the date in their life, so they stay in the life as someone who
        has died); the age the life will end at if the character grows old, which we pick at random
        and don&rsquo;t show you; and, when the life ends, how it ended, the character&rsquo;s age
        and four scores at the end, and a page about the whole life, written by an AI model (OpenAI)
        from that life and checked in the same way before we keep it. Finished lives stay in your
        account, so you can look back at them, until you delete your account, which deletes them
        all. While you are playing a life, the only notifications we send are that your battery is
        back and that your life is waiting, never with a name. Usage data records only that a stage
        ended or started, that a life ended (one of three reasons, the age and the stage), whether
        the character got what they wanted, and that someone in the life died, never who, a name or
        a word of it.
      </p>

      <h3>Your time zone and your phone&rsquo;s calendar (iPhone)</h3>
      <p>
        The iPhone app tells our server your time zone (for example, America/New_York) with each
        request, and we keep the latest one with your account. We use it to put plans your stories
        make on the right real dates: when a story makes a plan (&ldquo;party at maya&rsquo;s
        saturday&rdquo;) or someone in it invites you to something and you say yes, we store that
        plan with its date, time and time zone, where it is, who in the story it&rsquo;s with, and
        which story and scene it came from, so it shows on the calendar in the app and on the
        calendar on your desk. If you say no to an invite we keep that answer too, without showing
        it. These plans are part of your stories: only you can see them (never the other player in a
        story for two), they name only people you&rsquo;ve met in the story, and they&rsquo;re
        deleted with the story or your account. Our usage data records only that a plan was added or
        an invite answered, and how many people it&rsquo;s with, never what it is, when, or who. A
        guest&rsquo;s time zone isn&rsquo;t kept.
      </p>

      <h3>Usage data and crash reports</h3>
      <p>
        Unless you turn it off, the app sends usage events (for example, which step of signing in or
        onboarding you reached, or that you made the second of three choices) to PostHog, and crash
        reports (what the app was doing when it crashed, your Mac or iPhone model, its system
        version and Bramble version) to Sentry. Our server also records a few events, such as that a
        story finished being written and how long it took, or that you played a scene and whether
        the story came from ChatGPT or from our own stories (never which one). These are tied to a
        random account ID, not your name or email, and never include your messages, the names of
        people in them, or your stories. Crash and error reports never include replies you type,
        even when saving one fails. On iPhone they start before you sign up, under your guest
        account&rsquo;s random ID. For an account, the app also notes whether notifications are
        allowed, quiet (including kept quiet), turned off or not yet decided, and nothing else about
        them; for a guest, the server records which opening you saw, who the person you named is to
        you (for example, an ex), whether you chose pronouns, and how many scenes you played &mdash;
        never the name or the pronouns themselves. Turn them off in Bramble&rsquo;s Settings, with
        &ldquo;Share anonymous usage data and crash reports&rdquo;; that stops both the app and our
        server from sending them.
      </p>

      <h3>Notifications</h3>
      <p>
        If you allow notifications, Bramble shows them on your Mac when a story you imported is
        ready, and on your Mac when your energy is back after running out. Those are created on your
        device, say they&rsquo;re from Bramble, never name the people in your stories, and send
        nothing to us or anyone else. Turn energy reminders off in Bramble&rsquo;s Settings, or all
        of them in your device&rsquo;s Settings.
      </p>
      <p>
        On iPhone, once you have an account, the app asks iOS to deliver our notifications quietly:
        they appear only in Notification Center, with no banner, sound or lock-screen alert, and iOS
        doesn&rsquo;t ask you first; each one has iOS&rsquo;s own Keep and Turn Off buttons, and
        Keep keeps them quiet. If you allow notifications when the app or iOS asks, they show as
        usual. Either way, we can send them from our servers through Apple&rsquo;s push notification
        service. For that we store the push token Apple gives your installation of the app, which
        build type issued it, your time zone and when we last heard from the app, so we can reach
        you at a reasonable hour. We send them around the time of day you usually play, which we
        work out from when you answered in your stories over the last two weeks: times we already
        keep, nothing new is collected. Push notifications say they&rsquo;re from Bramble and never
        name the people in your stories or quote them. We delete the token when you sign out, when
        you delete your account, or when Apple tells us it no longer works. We also record when we
        sent each one and what kind it was: that your battery is back, or that your story is waiting
        (and which of two wordings it used; one of them says how many new texts are waiting, never
        who sent them). When a story you asked for in ChatGPT is ready, we send one notification
        saying so, and record only that it was sent in our usage data, if you share it. Sometimes
        someone in a story replies later, in real time: we store when that reply is due, write it
        then, and may send a notification when it arrives, saying how many new texts are waiting and
        never who sent them. Turn them off in Bramble&rsquo;s Settings or your device&rsquo;s
        Settings at any time.
      </p>

      <h3>Updates and downloads</h3>
      <p>
        Bramble for Mac is downloaded from, and checks for updates at, GitHub. Like any website,
        GitHub receives your IP address and the version of Bramble you have when it does.
      </p>
      <p>
        The iPhone beta is installed through Apple&rsquo;s TestFlight. Apple shares with us what
        TestFlight collects from beta testers: your device model and iOS version, when you install
        and open the beta, crash reports, and any feedback or screenshots you choose to send through
        TestFlight. Apple&rsquo;s TestFlight privacy notice in the TestFlight app describes what
        Apple itself keeps.
      </p>

      <h3>Our website</h3>
      <p>
        brambleworld.com doesn&rsquo;t use analytics or advertising cookies. We use PostHog to count
        visits and see which links on the site are pressed, without cookies and without recognising
        you from one visit to the next. Each visit tells PostHog the page, the site you came from,
        your browser and device type and, as with any web request, your IP address, which it may use
        to estimate your approximate location. We don&rsquo;t record what you type on the site, or
        your screen. Our hosting providers keep standard server logs, including IP addresses. If
        something breaks on the site, we record the error, without your IP address.
      </p>

      <h2>Who else handles your data</h2>
      <p>We use these providers to run Bramble. Each gets only what it needs:</p>
      <ul>
        <li>
          <strong>OpenAI</strong>: writes stories. It receives the conversations you send (to create
          a story) and the story so far, including the names and pronouns you give people and the
          pronouns you choose for yourself, to write each scene; and your answers to the questions
          about your last life, to check them with its moderation service and to write stories from
          them; and replies you type in a story on iPhone, first on their own to check them with its
          moderation service, and then, once they pass, as part of the story so far; and what
          ChatGPT sends us when you ask it for a story, or what a Bramble link from ChatGPT holds
          when you tap it, to sort it, check it and write the stories; and, once, the ending pages
          of stories you finished before we kept how your own character is doing, to write its
          starting point; and the facts your stories have settled about your character&rsquo;s life
          (who they&rsquo;re with, where they live, their school or work), whenever it writes for
          your stories, to keep them consistent, and, once, the ending pages of stories you finished
          before we kept those facts (titles, summaries and key choices), with the names of the
          people you met in them and what each is to you, to work them out; and, when you&rsquo;re
          dealt a life on iPhone, the made-up parts of that life we picked at random, to write them
          up, and, as you play it, what has happened in it and the choices you made, to write what
          happens next. Under OpenAI&rsquo;s terms for its API, it doesn&rsquo;t train its models on
          this data; it may keep it for up to 30 days to detect abuse.
        </li>
        <li>
          <strong>Clerk</strong>: sign-in and account security.
        </li>
        <li>
          <strong>Apple</strong>: App Attest, on iPhone, as described above. Apple certifies the key
          the app creates; we don&rsquo;t send Apple anything about you or your story. Apple also
          runs TestFlight, which installs the iPhone beta, as described above. If you signed in with
          Apple and delete your account, we also ask Apple to revoke Bramble&rsquo;s Sign in with
          Apple for your Apple ID, as described below. Apple delivers iPhone push notifications, so
          it receives the push token and the notification&rsquo;s text.
        </li>
        <li>
          <strong>Amazon Web Services</strong>: hosts our website, our servers and our database, in
          the United States.
        </li>
        <li>
          <strong>PostHog</strong> and <strong>Sentry</strong>: usage data and crash reports, as
          described above.
        </li>
        <li>
          <strong>GitHub</strong>: hosts app downloads and updates.
        </li>
      </ul>
      <p>
        We don&rsquo;t sell personal information, and we don&rsquo;t share it for targeted
        advertising. We would disclose information if the law requires it, to protect people from
        harm, or as part of a merger or sale of the company, in which case this policy would
        continue to apply to it.
      </p>

      <h2>People in your conversations</h2>
      <p>
        Your conversations include other people. When you send one, we process what it says about
        them, and the stories keep a model-written version of it, under the name you have for them.
        We never receive their phone numbers or email addresses. The same goes for someone you name
        when playing on iPhone: we keep the name and pronouns you give them, with your story, and
        nothing else about them. And for the people ChatGPT names when you ask it for a story, or in
        a link: their first names, who they are to you and the little it says about them, kept as
        part of your story. Stories are only shown to the account that created them. If you think
        you&rsquo;re in someone&rsquo;s Bramble story and want something removed, email <Mail />.
        Because we never receive phone numbers or email addresses, we may need help from the person
        who imported the conversation to find it.
      </p>

      <h2>How long we keep it</h2>
      <ul>
        <li>Conversations you send: at most 30 minutes.</li>
        <li>
          A guest account on iPhone and its story, if you don&rsquo;t sign up: 7 days, then deleted
          automatically.
        </li>
        <li>Counts of guest accounts created per IP address: 1 hour.</li>
        <li>
          Answers to the questions about your last life: with your account, until you delete them or
          your account. An answer the safety check flags is never kept.
        </li>
        <li>
          What ChatGPT sends to write a story, and the situations we keep from a Bramble link: until
          the story is written, or we decide we can&rsquo;t write one from it, usually a few
          minutes. If moderation flags it, it&rsquo;s never kept. The rest of what a link held is
          never kept.
        </li>
        <li>
          Your account and stories, including the pronouns you choose for yourself, your story
          phone&rsquo;s balance and transactions, the plans on its calendar, and your time zone:
          until you delete them, or ask us to.
        </li>
        <li>
          Replies you type on iPhone: with your story, until you delete it or your account. A reply
          the check flags, or that can&rsquo;t be checked, is never kept. The count of your flagged
          replies: 10 minutes from the first one it counts.
        </li>
        <li>Your story reports: until you delete your account.</li>
        <li>Download-page IP addresses: 15 minutes.</li>
        <li>
          Usage data and crash reports: for as long as our providers keep them for us, after which
          they&rsquo;re deleted automatically.
        </li>
        <li>Database backups: deleted on a rolling schedule, within 35 days.</li>
      </ul>

      <h2>Deleting your account</h2>
      <p>
        In the iPhone app, go to Settings and tap &ldquo;delete my account&rdquo;. You confirm with
        Face ID or your sign-in first, so nobody else can do it from your phone. It happens straight
        away: we delete your account, your stories, the people you added, your answers to the
        questions about your last life and everything else we hold about you in our database, your
        Clerk account and passkeys, and your usage data in PostHog. If you signed in with Apple, we
        also revoke Bramble&rsquo;s Sign in with Apple, so Bramble no longer appears under your
        Apple ID. Passkeys saved in your iCloud Keychain or password manager stay there until you
        delete them yourself.
      </p>
      <p>
        You can also email <Mail /> from the address you use for Bramble and ask us to delete your
        account, for example if you no longer have the app or can&rsquo;t sign in. We&rsquo;ll do
        the same within 30 days and confirm when it&rsquo;s done.
      </p>
      <p>
        Either way, copies in our database backups disappear as those backups expire. Deleting your
        account does not delete anything on your Mac; to remove that, delete the app.
      </p>
      <p>
        A guest account has no email address, so we can&rsquo;t find one from an email. You
        don&rsquo;t need to ask: it&rsquo;s deleted automatically, with its story, 7 days after it
        was created. Once you sign up, your account is deleted like any other.
      </p>

      <h2>Your rights</h2>
      <p>
        Wherever you live, you can ask us for a copy of your data, to correct it, or to delete it,
        and you can stop usage data and crash reports at any time in Settings. Email <Mail />;
        we&rsquo;ll answer within 30 days and won&rsquo;t treat you differently for asking.
      </p>
      <p>
        If you&rsquo;re in the European Economic Area or the UK, we rely on these legal bases: to
        provide the service you asked for (your account, the stories you create), your consent
        (sending a conversation, which you choose each time, and which you can withdraw by deleting
        your account), and our legitimate interests (keeping Bramble secure, understanding how
        it&rsquo;s used, and processing information about the other people in your conversations so
        we can make your stories). You can object to processing based on legitimate interests, and
        you can complain to your local data protection authority.
      </p>
      <p>
        If you&rsquo;re in California or another US state with a privacy law, you have the rights
        above to know, access, correct and delete. We don&rsquo;t sell or share personal information
        as those laws define it.
      </p>

      <h2>Where your data is processed</h2>
      <p>
        Bramble is run from the United States, and our providers process data there. If you use
        Bramble from elsewhere, your data is transferred to the United States.
      </p>

      <h2>Security</h2>
      <p>
        Data is encrypted in transit, conversations are encrypted while they&rsquo;re briefly
        stored, and access to our systems is limited to the people who run Bramble. No system is
        perfectly secure, but we&rsquo;ll tell you promptly, as the law requires, if a breach
        affects your data.
      </p>

      <h2>Children</h2>
      <p>
        Bramble is not for anyone under 16. We don&rsquo;t knowingly collect data from anyone
        younger, and we&rsquo;ll delete an account we learn belongs to someone under 16.
      </p>

      <h2>Changes</h2>
      <p>
        If we change this policy, we&rsquo;ll update the date at the top. If a change matters to how
        your data is used, we&rsquo;ll tell you in the app or by email before it takes effect.
      </p>

      <h2 id="contact">Contact</h2>
      <p>
        {LEGAL_ENTITY}, <Mail />. See also our <Link href="/terms">Terms of Service</Link>.
      </p>
    </LegalPage>
  );
}

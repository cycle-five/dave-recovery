# Narration transcript

Transcript of the narration recorded for the explainer video, with the scene each
part plays over. The scene lengths in `explainer.html` are fitted to this
recording, so re-recording means retiming the `dur:` values and the cue times in
each scene.

## 0:00 Title

Have you ever been on a Discord call, someone leaves, and everyone else freezes?

## 0:08 What it looks like

I'll be on a normal call, one person drops, and suddenly everyone else's audio and
video stop. My camera's still going, and it is for the rest of the call also. I
just can't tell, because everyone appears frozen.

The only way to fix this is currently to reload Discord. You drop out of the call,
come back, renegotiate the key, and hopefully the error doesn't immediately happen
again. Now you're fine.

## 0:42 Why a key change happens

Now, Discord calls are end-to-end encrypted, and they accomplish this by means of
a shared key that only the participants of the call know. So when somebody leaves,
they have to issue a new key. When somebody joins, they have to issue a new key,
so the new person can be in the encrypted circle, and so the person who just left
can't continue to listen in.

## 1:20 The bug

Now, on the web client, this encryption module has some bugs in it. Go figure. The
problem is, in the web build, they can't catch these bugs, or they don't. So the
whole module aborts and it doesn't tell Discord. So it just silently stops.

Everyone else has moved on to the next key in the sequence and I'm stuck with the
old one. Can't hear anything, can't see anything, because I can't decrypt it.

## 2:04 How often

Luckily, this only happens rarely. It is a known bug, but there's no patch yet.

## 2:11 The fix

So I developed with Claude, and am publishing, an open source plugin, DaveRecovery,
that wraps every call into this module. It creates a sort of fallback, or an escape
hatch, so that when it crashes, instead of taking down the entire module, it
properly reports it to Discord, to the server side, which has recovery procedures
in place for this type of thing. It refreshes, you get a new key, you get back in,
and you continue on like nothing happened.

## 2:58 The result

And my testing, which was with a synthetic injected crash and not one in the wild,
but everything else was the same, took about 200 milliseconds. Not bad.

## 3:11 End card

DaveRecovery is a Vencord userplugin. I run it on Vesktop. Source and a full
writeup are linked below.

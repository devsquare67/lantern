# Your checklist (deadline: Dec 28, 1:29 PM IST = Dec 27, 11:59 PM PST)

## 1. Get the API key and free credits (today)
1. Sign up at https://physiology.presagetech.com/ and copy your API key.
2. On the Premium checkout page, enter promo code **PRESAGEDEV26** under "Add promotion code".
   The total must show **$0.00** before you confirm. Only the first 250 people get it, and it must be redeemed by Jan 4.

## 2. Run it on your laptop
```bash
cd lantern
npm install
npm start
```
Paste the key, tick consent, and click **Start with camera**.
Play at least 3 full flights and check:
- [ ] The framing hint turns green and the bar fills
- [ ] Calibration says "Your lantern is ready"
- [ ] Breathing in moves the lantern **up**. If it moves down, click "Calibrate again".
- [ ] The pulse line appears on the results screen
- [ ] Closing your eyes for 1 second presses Continue/Fly. If face metrics aren't on your plan, Enter works.
- [ ] Note anything that feels off and tell Claude, so it can be tuned.

## 3. Push to GitHub (public)
```bash
git init && git add . && git commit -m "Lantern: breath-piloted game on Presage SmartSpectra"
git branch -M main
git remote add origin https://github.com/<you>/lantern.git
git push -u origin main
```
`.env` and `node_modules` are already in `.gitignore`. **Never commit your API key.**

## 4. Record the demo video (60–120 s, screen recording plus a small webcam overlay)
Judges check the video to confirm the SDK is really being used, so show **live** mode, not demo mode.
1. 0–10 s: the title screen and the consent notice. Say: "Lantern, a game you play with your breath."
2. 10–25 s: the framing check turning green, then close your eyes to continue (hands-free).
3. 25–45 s: calibration, following the ring.
4. 45–90 s: flying. Exaggerate slow breaths so the lantern clearly follows your chest.
   Hold your breath for a moment to show the lantern stops. Lean out of frame to show the auto-pause.
5. 90–110 s: the results screen (your breath against the path, pulse at the start and end).
Upload it to YouTube as **Unlisted**.

## 5. Publish on DEV
1. Go to dev.to and create a new post. Paste `SUBMISSION.md`.
2. Add screenshots, the video embed and the GitHub embed where the `<!-- -->` comments are.
3. Make sure the tags include **#devchallenge #presagechallenge**.
4. Write it in your own voice. Read it through and change anything that doesn't sound like you.
5. Publish before **Dec 28, 1:29 PM IST**. You can only submit one entry, and teams aren't allowed.

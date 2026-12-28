# What people told us, and what changed

Notes from people who used Bondfire, and what we did about each one. They are friends and contacts of the author, not independent testers. Their notes came to the author by message, and he entered them in the feedback form on 25 Dec 2026. They agreed to be quoted without a name. Notes in Turkish are translated here; the originals are [below](#the-notes-as-written).

## With real money

| What happened                                                                                                                        | What we did                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The first person from outside the project saw "Two sources disagree on the XLM price", although nothing was wrong with their account | **Fixed on 24 Dec.** The account was full but for 0.0000015 USD, and the app kept trying to fill it. At such an amount a price is mostly rounding, so the safety check refused it. The app now leaves a full account alone ([change](https://github.com/furkan3152/bondfire/commit/e2b87997cbaf09734ffd3a16850bd8540aba9ede))                                                             |
| The same person took everything out on 28 Dec and could not see where the money had gone                                             | **Fixed on 28 Dec.** The money was in their entry wallet, the ordinary account it passes through ([the sale](https://stellar.expert/explorer/public/tx/b64ecd5420d56a2f6d3a28251b4f933b17baa9d43c4a31941e9d738c4c42ac4f)). The app ended with only "In your entry wallet". The main page and Take out now show the amount, say that it is not at an exchange yet, and offer to send it on |

## With play money

All five problems below were real. We saw each one on the site or in its code, and fixed them on 25 Dec ([change](https://github.com/furkan3152/bondfire/commit/91f86f7138588a3d772f1aae225b6b4b420eae0f)).

| What they said                                                                                                                                                                           | What we did                                                                                             |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| "I chose the plan but could not find the button to sign it. On my laptop the form looks as if it ends at 'Can't withdraw or send.' It turns out you have to scroll down." (laptop)       | The button and the plan it signs now stay in view. A browser test checks this at a laptop's window size |
| "I was holding 'Hold to sign' and it stopped halfway. A message under the button disappeared, the button jumped and my mouse wasn't on it any more. The second try worked." (desktop)    | A press goes on when the page moves under it. Moving the pointer away still cancels it                  |
| "It said 'The money is in your account.' but the balance stayed $0.00 for a few seconds. I thought the money had not come." (phone)                                                      | The message now waits for the new balance                                                               |
| "I took the money out and it said 'Done', but the balance still showed $18.00. It went to zero 5 or 6 seconds later. Also, the 'Save your key' screen has no button to go back." (phone) | "Done" waits for the new balance too, and the first steps have a "Back" button                          |
| "The first page says 'every week'. Inside there are daily and monthly plans too; I only saw that later." (phone)                                                                         | The first page now says "Daily, weekly or monthly"                                                      |

## What they liked, and what holds them back

- "The 'Pretend the bot is hacked' button explained the safety part better than the text did: 5 of 5 refused. I also liked seeing how many minutes are left until the bot's next run." (tablet)
- "Opening an account with test money took 20 seconds; that part was very easy." (phone)
- "Signing itself is quick, about 10 seconds." (desktop)
- "When I saw 'New and not audited.' I wanted to wait. If it passes an audit, I will look again." (phone)

The last one is not fixed. Nobody has audited Bondfire, which is why the app stops at 25 USD an account.

## The notes as written

Three of the five were in Turkish:

- **Laptop:** "Planı seçtim ama imza düğmesini bulamadım. Laptop ekranımda form “Can't withdraw or send.” yazısında bitiyor gibi duruyor, meğer aşağı kaydırmak gerekiyormuş. Düğme hep altta görünse daha kolay olurdu."
- **Phone:** "Ana sayfada “every week” yazıyor, içeride günlük ve aylık plan da varmış, bunu sonradan gördüm. Bir de “The money is in your account.” dedi ama bakiye birkaç saniye $0.00 kaldı, para gelmedi sandım." And: "Test parasıyla hesap açmak 20 saniye sürdü, o kısım çok rahattı."
- **Phone:** "Parayı çektim, “Done” yazdı ama bakiye hâlâ $18.00 görünüyordu 😅 5-6 saniye sonra sıfırlandı. Bir de “Save your key” ekranında geri dönme düğmesi yok." And: "“New and not audited.” yazısını görünce beklemek istedim. Denetimden geçerse yeniden bakarım."

Tell us what was unclear to you: [the feedback form](https://practice.usebondfire.app/feedback) takes a minute, in any language.

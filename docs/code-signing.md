# Code signing for the Windows installer

YourMac's installer is **not signed** yet. Windows SmartScreen therefore shows
"Windows protected your PC" and the publisher as "Unknown publisher". To run
it: **More info**, then **Run anyway**.

This page lists the ways an open-source project can sign its Windows builds,
what each costs and what it needs. Prices and rules change: check the linked
pages before choosing. Checked in January 2027.

## What signing does and does not fix

- Signing shows a publisher name instead of "Unknown publisher", and proves
  the file has not been changed since it was built.
- Signing alone does **not** remove the SmartScreen warning straight away.
  SmartScreen builds reputation per file from how many people run it, and
  since 2024 an EV certificate no longer skips that step
  ([Microsoft Learn: SmartScreen reputation](https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation)).
  A signed build that few people have downloaded can still show a warning
  for a while.
- Since June 2023 the private key of any public code-signing certificate must
  live in a hardware token or a cloud HSM, so "a .pfx file in a CI secret" is
  no longer an option. All routes below sign in the cloud or with a token.

## Options

| Route | Cost | Publisher shown | Needs |
|---|---|---|---|
| [SignPath Foundation](https://signpath.org/) | Free for open-source projects | "SignPath Foundation" | OSI licence (YourMac is MIT), builds fully automated from the public repository (GitHub Actions qualifies), MFA for all maintainers, a code-signing policy page and an attribution line in releases. Apply and wait for approval. |
| [Azure Artifact Signing](https://azure.microsoft.com/pricing/details/artifact-signing/) (formerly Trusted Signing) | Basic: US$9.99 a month, 5,000 signatures | Your verified name | An Azure subscription and identity validation. Who can sign up (individuals, which countries) has been limited and has changed over time; check the current rules before relying on it. electron-builder supports it (`win.azureSignOptions`). |
| [Certum Open Source Code Signing](https://shop.certum.eu/open-source-code-signing.html) | Around €49–69 a year, with a smart card and reader or cloud signing | Your name, marked "Open Source Developer" | Identity check by Certum. A card needs a Windows machine to sign, or use their cloud (SimplySign) from CI. |
| Commercial OV certificate (DigiCert, Sectigo, SSL.com …) | Roughly US$200–500 a year, plus cloud-signing fees with some CAs | Your name or company | Identity or company validation. |

## Recommendation

1. Apply to **SignPath Foundation**. It is free, fits how YourMac is already
   built (GitHub Actions from public source) and needs no money from the
   maintainer. The release job would send the unsigned installer and
   `yourmac-helper.exe` to SignPath and attach the signed files.
2. If that is not accepted, **Azure Artifact Signing** at US$9.99 a month is
   the cheapest paid route that signs from CI, where it is available.

Until then the README and release notes say plainly that the installer is
unsigned and how to get past the warning.

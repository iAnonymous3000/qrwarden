# Link services review

Reviewed 2026-12-27 UTC. Retained the original 22 shorteners, including legacy domains where printed codes may still circulate. On 2026-12-29 UTC we added a 23rd shortener, `forms.gle`, and reviewed four shared publishing hosts. The freshness check keeps the earlier date until both lists have been reviewed in full.

## Link shorteners

The signal means a service has supported indirect links. It cannot establish the current behavior, reputation or ultimate destination of any individual URL. No sample short links were followed.

| Domain | Evidence for retaining it |
| --- | --- |
| `bit.do` | Historical service listed by both [Altmetric](https://github.com/altmetric/embiggen/blob/main/shorteners.txt) and [MISP](https://github.com/MISP/misp-warninglists/blob/main/lists/url-shortener/list.json). Current availability is unverified. |
| `bit.ly` | [Bitly](https://support.bitly.com/hc/en-us/articles/4408507361165-How-do-I-change-my-default-domain-for-creating-links) identifies its default short domain. |
| `buff.ly` | [Buffer](https://support.buffer.com/articles/shortening-and-unshortening-links-dgev2p41yY) offers this shortening option for social channels. |
| `cutt.ly` | [Cuttly](https://cutt.ly/url-shortener-features) offers short links and editable destinations. |
| `dlvr.it` | [dlvr.it](https://dlvrit.com/blog/custom-url-shortener/) documents the default short URL before custom branding. |
| `forms.gle` | [Google Forms](https://support.google.com/docs/answer/2839588?hl=en) offers shortened responder links. The [Google Docs Editors community](https://support.google.com/docs/thread/203990463/forms-gle-not-working?hl=en) identifies the short domain. |
| `goo.gl` | [Google](https://developers.googleblog.com/en/google-url-shortener-links-will-no-longer-be-available/) describes partial deactivation. Previously issued redirects can still exist. |
| `is.gd` | [is.gd](https://is.gd/description.php) documents forwarding. |
| `j.mp` | [Bitly](https://support.bitly.com/hc/es/articles/4423884643725--Qu%C3%A9-pas%C3%B3-con-los-enlaces-cortos-de-j-mp-y-bitly-com) says previously issued links can remain active. |
| `lnkd.in` | [Bitly](https://support.bitly.com/hc/en-us/articles/4407004390029-Why-does-LinkedIn-change-my-short-links) documents LinkedIn rewriting external links. |
| `me-qr.com` | [ME-QR](https://me-qr.com/) offers dynamic QR codes whose destinations can change. |
| `ow.ly` | [Hootsuite](https://help.hootsuite.com/s/article/shorten-track-links) documents link shortening. |
| `qrco.de` | [QR Code Generator](https://support.qr-code-generator.com/hc/en-us/articles/7664232533133-Why-did-a-QR-Code-or-link-bring-me-to-the-Help-Center) identifies this short domain for dynamic codes. |
| `rb.gy` | [Rebrandly](https://support.rebrandly.com/en/articles/469545-isn-t-rebrandly-a-free-link-shortener) identifies this domain for free links. |
| `rebrand.ly` | [Rebrandly](https://www.rebrandly.com/blog/is-rebrand-ly-safe) identifies its generic short domain. |
| `s.id` | [s.id](https://home.s.id/lo/en/shortener/perpendek-link-gratis) offers link shortening. |
| `shorturl.at` | [ShortURL](https://www.shorturl.at/terms-of-service.php) describes shortened links in its terms. |
| `t.co` | [X](https://help.x.com/en/using-x/url-shortener) documents this service for shared links. |
| `t.ly` | [T.LY](https://t.ly/) offers link shortening. |
| `tiny.cc` | [Tiny.cc](https://tiny.cc/) offers short links. |
| `tinyurl.com` | [TinyURL](https://tinyurl.com/) offers short links. |
| `trib.al` | [trib.al](https://web.trib.al/) identifies its link shortening service. |
| `v.gd` | [v.gd](https://v.gd/description.php) documents forwarding. |

## Shared publishing hosts

The named service can host other people's material under paths or subdomains. Check the whole host or a subdomain boundary. Avoid extending a service-specific entry to a parent such as `google.com`. An individual page may belong to the platform itself. This short list supplements the private section of the Public Suffix List without changing domain boundaries.

| Host | Evidence for including it |
| --- | --- |
| `docs.google.com` | [Google Workspace](https://support.google.com/a/users/answer/13004062?hl=en) documents sharing files using a path on this host. |
| `linktr.ee` | [Linktree](https://linktr.ee/help/articles/5434143-about-linktree-username) documents a username in the path for individual profiles. |
| `sharepoint.com` | [Microsoft](https://learn.microsoft.com/en-us/sharepoint/change-your-sharepoint-domain-name) documents separate organizations' SharePoint subdomains. |
| `sites.google.com` | [Google Sites](https://support.google.com/a/users/answer/9310269?hl=en) documents publishing a site at a path on this host. |

At least every 90 days, check provider documentation or corroborating records for each entry in both lists. Check legacy domains for changes of use, review proposed additions against the same standard, and document removals. Update this record, the pinned lists and their provenance together. Verify exact matches, suffix boundaries and the effect on the confirmation step. Avoid visiting user-generated links.

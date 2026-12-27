# Audience report

What YouTube says about the public videos and Shorts; one dated section per pull. Pull 1 was read by hand from Studio's
Advanced-mode exports (Content table, Lifetime; the audience-retention chart per video). Pulls after Pull 1 come from the
YouTube Analytics API through `npm run audience -- pull`, which records them in `docs/audience.json`, and
`npm run audience -- report` writes each section from that history. The numbers never reach the evidence, a script or a
verdict.

**Columns.** A section from the API has `Output | Views | Watch time | Avg view duration | Avg % viewed`, per output and
for all outputs, over each output's lifetime and over the last 28 days. The format has no thumbnail impressions and no
click-through rate: they exist only in YouTube Studio (Pull 1's two extra columns came from its export). A Short's row
keeps views, watch time and average view duration, its `Avg % viewed` left empty, with no "shown in feed" or "swiped
away" column.

**Reading guidelines.** Every available number is shown. Under 100 views a percentage is a few viewers' behaviour and
is read as such, not as a trend; under 1,000 impressions a click-through rate is noise and is marked so; audience
retention is read only where YouTube drew the curve (it draws none under a minimum of views). A handful of views on every output are our own checks after a launch. A finding is a drop that lines up with
a chapter or scene start; a curve that only slopes is the normal shape of any video and says nothing by itself.

## Structure to read the curves against

Chapter starts are the description's chapters (`video/review/review.json`); scene starts are the timeline's
(`video/timeline.json`). Neither script carried a pacing warning.

**Is a heat pump cheaper to run than a gas furnace?** (`Id8na7dYSTM`, 8:10, public since 2026-10-28)

| Time | Chapter / scene                                         |
| ---- | ------------------------------------------------------- |
| 0:00 | Hook (sc01 list, sc02 question 0:09)                    |
| 0:18 | Q1 Is a heat pump cheaper to run than a gas furnace?    |
| 0:19 | quotes sc03-sc05 to 0:52; question sc06; list sc07 0:59 |
| 1:13 | stat tiles; bar 1:28; excerpt 1:43                      |
| 1:59 | question; bars 2:02, 2:22; question 2:39; excerpt 2:41  |
| 2:54 | stat tiles; excerpts 3:11, 3:27; list 3:46; title 4:03  |
| 4:12 | transition                                              |
| 4:21 | Q2 Does a heat pump pay for itself, and when to buy?    |
| 4:21 | quote; question 4:32; title 4:39; bar 4:52              |
| 5:18 | stat tiles 5:18, 5:35; transition 6:00; stat tiles 6:02 |
| 6:31 | title; lists 6:38, 7:02; title 7:24                     |
| 7:35 | Close (sc34 list 7:36)                                  |
| 7:54 | End card                                                |

**Does the upfront cost eat the savings?** (`Z1cAlTwainc`, 6:44, public since 2026-11-04)

| Time | Chapter / scene                                                  |
| ---- | ---------------------------------------------------------------- |
| 0:00 | Hook (sc01 title, questions 0:10, 0:14)                          |
| 0:20 | Q1 What does a heat pump really cost compared with the usual buy |
| 0:21 | quotes to 0:39; list 0:39; stat tiles 0:47                       |
| 1:11 | transition; stat tiles 1:13, 1:26; excerpts 1:41, 1:55           |
| 2:10 | stat tiles 2:10, 2:31; excerpt 2:40; stat tiles 2:54 (32 s)      |
| 3:26 | list; question 3:40                                              |
| 3:46 | Q2 What heat pump tax credits and rebates are left in 2026?      |
| 3:46 | quote; stat tiles 3:56; excerpt 4:05; quote 4:19; excerpt 4:27   |
| 4:47 | quote; excerpt 4:55; stat tiles 5:18, 5:34; excerpt 5:48         |
| 5:55 | list; list 6:10                                                  |
| 6:09 | Close                                                            |
| 6:28 | End card                                                         |

Shorts (`e9V5aL-Q5ds` the panel upgrade 0:46, `RBWEHnO9NsE` heat pump vs furnace plus AC 0:47, `6NIcFUy-0E4` tax credit
ended 2025 0:51; all public since 2026-11-04): hook, finding, close; no chapters.

## Pull 1: 2026-11-07 (Studio Advanced mode, Content, 2026-10-23 to 2026-11-06)

Studio's export gives views, watch time, subscribers, thumbnail impressions and click-through per output; average view
duration below is watch time divided by views, average percentage viewed that duration over the length. No retention
curve: none of the five outputs has the views Studio needs to draw one.

| Output                                              | Views | Watch time | Avg view duration | Avg % viewed | Impressions | CTR   |
| --------------------------------------------------- | ----- | ---------- | ----------------- | ------------ | ----------- | ----- |
| Is it cheaper to run than gas (video, 8:10)         | 9     | 3.8 min    | 25 s              | 5%           | 444         | 0.45% |
| Does the upfront cost eat the savings (video, 6:44) | 6     | 0.9 min    | 9 s               | 2%           | 299         | 0.67% |
| Short: heat pump vs furnace plus AC (0:47)          | 8     | 1.4 min    | 10 s              | 22%          | 50          | 0%    |
| Short: the panel upgrade (0:46)                     | 6     | 1.1 min    | 11 s              | 24%          | 24          | 4.17% |
| Short: tax credit ended 2025 (0:51)                 | 5     | 0.7 min    | 8 s               | 16%          | 56          | 0%    |
| **All five**                                        | 34    | 7.9 min    | 14 s              |              | 873         | 0.57% |

The channel total for the range is 40 views and 13.9 minutes: the other 6 views (2026-10-25, 11-02, 11-03) are on
outputs not in the table, the fixture's unlisted uploads and their checks. Zero subscribers gained.

**When the views came.** Each output's views sit on its launch day and the next: the first video 2 + 6 + 1 on
2026-10-28 to 10-30 and none since; the four of 2026-11-04 took 18 views that day, 7 the next, 0 on 11-06. That pattern is
consistent with our own post-launch checks (open, confirm, close) making up most of the views; the export cannot tell
ours from a visitor's. The 25 s and 9 s average durations on eight- and seven-minute videos are averages over six and
nine views: they say the typical view was short, not how far any one viewer got.

**Impressions.** 873 thumbnail impressions over two weeks, 0.57% clicked. Under the 1,000 guideline and spread over
five outputs, the rates (0% to 4.17%) are one or two clicks each and say nothing about the thumbnails or titles; the
count itself says YouTube is showing the videos to a few hundred people and almost none click.

**Enough traffic to read anything?** No. 34 views, an unknown but probably large share of them ours, no retention
curve, one or two clicks per output.

**Drop-offs the structure explains?** Not readable: without a curve there is no drop-off to place against the chapter
and scene starts above.

**Anything to do differently?** Nothing the data supports. The only external number of any size is 873 impressions at
0.57%, and two weeks of a new channel with five uploads is too little to call that a title or thumbnail problem.

**Decision (Jon, 2026-11-07): Plan G closed.** The numbers are recorded; no further pull is scheduled and nothing is
built. A later hand pull makes sense only once there are more videos and some traffic that is not ours.

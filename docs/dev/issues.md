# Issues

Issues have a type. An **Epic** is a goal of the [roadmap](https://github.com/orgs/neithly-com/projects),
made of **Features**, its sub-issues. A small Feature is one pull request; a larger one is made of
**Tasks**, one pull request each. A **Bug** stands alone or under any of them. The forms of _New issue_ ask what each one needs.

A Feature too large for one pull request has its Tasks as sub-issues before work starts on it.
While you work, comment on the issue each time you meet a particularity: a choice you made alone, a
trap, a deviation from the plan, a limit. What is left for later, minor
remarks aside, also gets an issue of its own, linked in the pull request. The trail stays in the
issue; non-obvious code is explained in the body of the commit that adds it.

The status of each issue follows its code through the branches, by itself: _In review_ when its pull
request is open, then _On dev_, _On staging_ and _Released_ as its code reaches those branches. An
issue is closed once a pull request merged in `dev` closes it (a pull request that says _Part of_
an issue does not). A Feature or an Epic is _In progress_ as soon as a sub-issue is past _Ready_,
then as far as its lowest sub-issue (_On dev_, _On staging_, _Released_), and is closed with the
last of them. Every push to `dev`, `staging` or `main` reads the whole project again, so a missed
event is made up.

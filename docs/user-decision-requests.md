# User decision requests

A user decision request is a question that you, the user, have to decide, written
down by a conversation so that it is not lost. It stays in the Project when the
conversation is compacted, ends or hands its work to another one, and it keeps
your answer in your own words.

**Recording a request does not ask you.** Nothing appears on your screen because a
request was written. You see the question when a conversation puts it to you, or
when you open one of the views named below.

## When a conversation records one

- The question must outlive the conversation's context, for example because the
  work goes on for a long time without the answer.
- The question travels to another conversation, for example from a member to the
  [coordinating conversation](role-coordination.md#several-conversations-for-one-outcome).

A question asked and answered in the same exchange needs no record. Nothing is
recorded per turn, and Lode never makes a request out of what it reads: a
conversation writes each one on purpose.

## What it says

Only the question is required. A request can also say why it is needed now, the
options, a recommendation (always shown as advice), what goes on without the
answer, and which to-dos wait for it. The state of those to-dos is read when the
request is shown, so finishing one changes the view without a change to the
request. A to-do that cannot be found is shown as not found. If a work record of its
Session cannot be read, the view says that the state may be older or is unknown.
Lode usually checks this through its record index. If a damaged record names none of
the to-dos shown and its file kept its size and has a time older than the index, the
index misses the damage; reading the records themselves finds it.

A request names the Session that raised it. It can name the coordinating Session
it is raised to; without one, the conversation keeps the question for you itself.

It is either `ordinary` or `protected`. A protected question is one that Lode
takes only from your own current reply, such as a Product Canon review, a
ReviewDecision or a Conformance Finding disposition. The record of such a question
decides nothing: the decision is made through its own operation, in the
conversation that applies it.

## States

| State | Meaning |
| --- | --- |
| `open` | Recorded. Nobody has said that it was put to you. |
| `presented` | A conversation recorded that it put the question to you. |
| `answered` | Your answer is recorded, in your words. |
| `coordinator-answered` | The coordinating conversation decided it itself and gave its reason. This is not your decision, and every view says so. |
| `withdrawn` | The question no longer needs an answer. The reason is recorded. |
| `replaced` | A later request names this one. The view leads to that question and keeps what was recorded here. |
| `conflict` | Two copies of the Project recorded different things. Both are shown and neither counts. |

An answer, a decision of the coordinating conversation and a withdrawal close the
request, and nothing more is added to it. They can follow `open` directly: you may
answer before anyone noted that the question was put to you.

**Asking again.** If you change your mind, or the same question comes up on a new
occasion, that is a new request which names the earlier one. The earlier one is
then shown as replaced, with the question that replaced it, and counts as closed.

Lode itself recognises only the same request: the same Session raises it again and
every part of it is the same, word for word. While the earlier one is still open,
that returns the request already recorded. Once it is no longer open, Lode refuses,
so its old answer is never taken for a new one. The same question with another "why
now" or other options is recorded as a new request, and Lode does not connect the
two unless the new one names the earlier one.

**Two copies of a Project.** The records are files that Git merges like any others.
If two copies each added something to one request, both records arrive and the
request is shown as `conflict`, with both ends. Lode picks neither and adds nothing
more to it; it still counts as waiting. A new request that names it settles the
question. When both copies recorded the same thing after the same record, Git
reports a conflict in that one file, because the time differs. Take either side
whole; both say the same.
[Moving a Project](project-portability.md) has the details.

**Unreadable.** A request with a damaged or missing record, or with a record that
breaks the rules below, is listed as unreadable and not counted as waiting. A new
request can replace it too.

## Who records what

| Record | Session that may write it |
| --- | --- |
| Put to you (`presented`) | The raising Session or the coordinating Session the request names |
| Your answer (`answered`) | Ordinary: the raising or the coordinating Session. Protected: only the raising Session |
| Decided by the coordinating conversation (`coordinator-answered`) | The coordinating Session, never for a protected question |
| Withdrawn (`withdrawn`) | The raising or the coordinating Session |
| Changed list of waiting to-dos (`waiting-work`) | The raising or the coordinating Session |

Lode refuses a record from any other Session, and applies the same rules again
when it reads. A record that breaks one, for example because a file was written by
hand, makes that request unreadable; the others are still listed.

**What the check on protected questions does not prove.** It keeps an answer that
was passed on from ending up in a protected question by accident. It does not show
that you answered in the conversation that asked:

- Two conversations can work in one Session, a conversation without a Session of
  its own is counted to the default Session, and after `/clear` or compaction the
  Session is still the same one.
- A call can name any Session. Each record says how its Session was determined, and
  the list shows when it was named in the call or is the default Session.
- The conversation that raises the question says whether it is protected. If it
  says nothing, the question is ordinary.

## Your words

Your answer is stored exactly as it was given: no trimming, no changed line ends,
nothing shortened. An answer that is too long, or that is not valid text, is
refused instead of being changed. Views show your words in full, with two
exceptions. A search in the project graph shows the start unless details are asked for,
and when Lode refuses to record the same request again it quotes just the start and says so. A note
by the conversation that recorded them is kept apart and labelled as a note.

Lode cannot know that the words are yours. The record says that a conversation
conveyed them, which one and when.

## Where you see it

- **Ask for it.** "Which questions are waiting for me?" A conversation reads them
  with `lode_user_decision_list`.
  A long list leaves whole requests out and names them; asked for alone, each is
  shown in full. A Host may hand a long answer to the model as a file.
- **When a conversation starts**, it is told how many requests concern it, not
  what they ask. [Session work context](session-work-context.md#recorded-questions-at-the-start-of-a-conversation)
  says which ones count.
- **By searching.** The project graph finds a request by any word in it, also a
  closed one. See [Graph discovery](graph-discovery.md#questions-that-wait-for-the-user).
- **In the [Graph Explorer](graph-explorer.md)**, on the status tab. The page is a
  copy from the moment it was made.
- **In [published documents](work-document-projection.md)**, when you publish the
  Project to Obsidian. For now a Notion publication leaves the questions out.

None of these is live, and none of them alerts you.

## On the command line

```text
lode-agent decision list <project>
lode-agent decision raise <project> --question "Ship the export in this release?"
lode-agent decision presented <project> --request <id> --follows <id>
lode-agent decision answered <project> --request <id> --follows <id> --user-words-file <file>
```

`--follows` names the record the new one continues; the answers of these commands show
it as long as the request can take another record. If another conversation wrote in
between, the command is refused and tells you to read again, so two conversations
never overwrite each other. A new question that replaces an earlier one is raised with
`--input` and names it in `supersedes`.

The answer is read from a UTF-8 file, or from standard input with
`--user-words-file -`, because a shell can change quotes, line ends and special
characters in a command. PowerShell adds a line end to text it passes on through
standard input, so a file is the exact way there. `lode-agent help-all` lists the
other commands and their options.

A conversation uses `lode_user_decision_update` for the same steps. When Lode
recognizes a tool call as a subagent's, that call can read the requests but not change
them, unless you switched that protection off with `LODE_SUBAGENT_WRITE_GUARD=off`
([Runtime adapters](runtime-adapters.md)).

## Files

The records are ordinary JSON files under `.lode/user-decisions/`, one folder per
request. Each file is written once and never changed; an answer is a new file. Do
not put a password, key or token into a question or an answer: Git tracks these
files unless you ignore them, and they travel with the Project folder.

An export carries the requests that the exported Session raised, that are raised
to it, or that its work records cite, with their answers. If a newer request
replaced one of them, that one travels too. See
[Project portability](project-portability.md#questions-for-the-user-in-a-bundle).

## What it does not do

A request is evidence (plane P3). It grants no permission to act, approves
nothing, changes no direction and replaces none of the reviews Lode requires. It
does not stop other work, and Lode does not chase an answer.

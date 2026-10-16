# Learning Path

An Obsidian sidebar tutor that turns a note name into a guided learning note.

Create an empty note named **Concurrency in Kotlin**. The tutor uses the filename (without `.md`) as the topic. Obsidian’s title at the top is enough; no `#` heading is needed in the body.

The tutor assesses your prior knowledge, creates a prerequisite graph, and teaches one concept at a time. Lessons start from practical problems or historical puzzles. Each lesson ends with a multiple-choice concept check and a central-fact recall check. Both must be correct in the same attempt before dependent concepts unlock. A missed answer leads to a new explanation and fresh questions, while preserving the previous attempt.

## Install

Requires Obsidian **1.11.4 or newer**, an OpenAI API key, and API billing enabled for that key.

1. Copy the built `dist/learning-path` folder into your vault’s `.obsidian/plugins/` directory. It contains `main.js`, `manifest.json`, and `styles.css`.
2. Reload Obsidian, then enable **Learning Path** in **Settings → Community plugins**.
3. Open **Settings → Learning Path**. Use the API key control to create or select an Obsidian secret containing your OpenAI API key. The default model is `gpt-5-mini`; you can change it.
4. Open your topic note and run **Learning Path: Learn from this note** from the command palette, or click the route icon in the ribbon.

Only the selected note is sent to the OpenAI API. Linked notes and the rest of your vault are not read. Web verification is enabled by default and adds search usage; its consulted sources are saved with the material. Requests use `store: false`. Your API key stays in Obsidian’s secret storage, outside the learning note and plugin settings. A ChatGPT subscription does not supply API billing.

## Learn and resume

- Answer 3–5 starting questions. “Not sure yet” is useful diagnostic information.
- Build the path from your results, then begin the first lesson.
- Read, answer both checks, and continue when ready. There is no session timer.
- After the checks, use **Ask the tutor** for another example or clarification.
- Close the sidebar or Obsidian whenever you like. Reopen the same note and command to resume at the saved question, with the same answer order.
- After completing a path, choose **Build a more advanced path** to continue from the concepts you just checked. When there are multiple useful directions, the tutor asks you to choose before building the next path. A single natural direction proceeds directly. Suggestions and your choice are saved in the note, including while you pause at the choice.

The advanced path extends the existing graph in the same note. Completed concepts, lessons, and assessments remain as its foundation. New concepts unlock through the same prerequisite and quiz checks. You can continue again after completing an advanced path.

The sidebar stays attached to its chosen note. Opening another note does not redirect an in-progress lesson; run the command again to switch learning notes. Finish or cancel an active request before switching.

## The note is the memory

The note contains a Mermaid prerequisite graph, progress checklist, lessons, sources, questions, chosen answers, feedback, and follow-up explanations. A hidden HTML comment at the end holds a versioned JSON record, including unfinished quizzes. No learning state depends on server-side conversation history or a separate database.

You can add your own prose anywhere outside the generated learning-path summary and state comment. The plugin refreshes the summary and appends new material; it does not rewrite previous lessons or your annotations. Don’t edit the generated markers or hidden JSON. Manual checklist changes do not grant mastery. Damaged records and conflicting saves stop with an error; restore the intact record through Obsidian File recovery or your version history. Reload after another session changes the saved state.

## Development and checks

```sh
npm install
npm run check
```

This runs the native Node test runner, TypeScript checks, and the plugin build. Production code has one bundled dependency, Zod, for validating AI output and saved note state. Obsidian provides the UI, Markdown renderer, secret storage, and file operations.

Tests cover a full assessment-to-completion journey, prerequisite locking, fresh-question retries, advanced paths with branch selection, resume while choosing a direction, continued graph growth, backward compatibility with existing notes, Markdown round trips, preservation of handwritten changes, conflicting saves, corrupted records, answer shuffling, and API payload/error handling. The sidebar also received a browser smoke test with simulated Obsidian and API responses. A live API request and native Obsidian rendering have not been tested yet.

## First-version limits

Multiple-choice checks provide evidence of recognition and reasoning; they are not a guarantee of long-term recall. There is no spaced-review scheduler or code execution in this version. The starting assessment is short rather than an exhaustive adaptive exam. Web search provides sources, but factual accuracy still depends on the model. If enabled verification returns no sources, the step fails instead of pretending it was verified.

The whole learning record is sent on each request. At 240,000 serialized characters, the plugin asks you to start a follow-on note rather than silently drop earlier context. Cancelling discards a late response locally; an API request already sent can still finish and incur usage. Current support is for the OpenAI Responses API, not arbitrary cloud providers.

## Inspiration and API references

Inspired by [Amos Blomqvist’s learning system](https://github.com/amosblomqvist/learn), particularly its prerequisite-first teaching and practical discovery approach. This implementation is written for Obsidian and the preferences established in this project.

- [Obsidian plugin API](https://github.com/obsidianmd/obsidian-api)
- [OpenAI structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs)
- [OpenAI web search and source metadata](https://developers.openai.com/api/docs/guides/tools-web-search)

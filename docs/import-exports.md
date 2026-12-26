# Import conversation exports

Use one file and one destination project per import. Choose a file containing conversations you approve for that project. Web exports map every supported conversation in the selected file to the explicitly supplied root. Use `--local` to store the imported history on this device. The default queues it for sync to your Memrova server, where it is readable for search and processing.

```sh
memrova import --source chatgpt-web --path ./conversations.json --profile personal \
  --project demo --root /absolute/path/to/demo --consent --local
```

| Source        | Input                                                                      | Imported records                                                                      |
| ------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `chatgpt-web` | An extracted JSON array of conversations with `mapping` and `current_node` | User and visible assistant text on the current branch                                 |
| `claude-web`  | An extracted JSON array of conversations with `uuid` and `chat_messages`   | Human and assistant text blocks, or the message `text` field when `content` is absent |
| `generic`     | A UTF-8 JSON Lines file in the format below                                | Text records mapped to the approved project                                           |

Supply the extracted file directly. Each input must be an uncompressed regular file up to 64 MiB. The Web parsers were tested with synthetic fixtures for these specific structures. The vendors document how to request an export. Their export JSON may change. [OpenAI's export instructions](https://help.openai.com/en/articles/7260999-how-do-i-export-my-chatgpt-history-and-data) · [Anthropic's export instructions](https://support.claude.com/en/articles/9450526-how-can-i-export-my-claude-data)

## Generic JSONL v1

Provide one JSON object per line, up to 4 MiB per line. Each record requires `version: 1`, stable `conversation_id` and `message_id` strings, a `role`, a `timestamp` and `text`. Supported roles are `user`, `assistant`, `system`, `tool` and `developer`. Use an ISO 8601 timestamp or Unix seconds or milliseconds. Optional fields are `seq`, `parent_id`, `title`, `model`, `branch` and `cwd`. Use a nonnegative integer for `seq` and the preceding message's `message_id` for `parent_id`. The importer uses file order to assign sequence numbers when `seq` is omitted.

```jsonl
{"version":1,"conversation_id":"planning","message_id":"one","role":"user","timestamp":"2026-01-01T12:00:00Z","text":"Summarize the test results."}
{"version":1,"conversation_id":"planning","message_id":"two","role":"assistant","timestamp":"2026-01-01T12:00:05Z","text":"All fixture tests passed.","parent_id":"one"}
```

For records with `cwd`, Memrova checks that the absolute local path resolves under the approved root. Records without `cwd` use the approved root. The importer applies the project's privacy rules and masks recognized secret patterns before storing messages. It skips Web attachment and tool payloads. Unknown input structures stop the import and report `unknown_format`. Earlier accepted records can be imported again safely by preserving the source, profile, project and native IDs.

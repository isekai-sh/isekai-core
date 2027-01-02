# Connect an AI agent

An agent such as Claude Code can look after your posts: find what failed, look at images and describe them, approve or reject what waits in Review, write titles and tags, schedule, and ask you to publish. It talks to your Isekai with MCP (the Model Context Protocol), within what you allow, and everything it does is listed in Isekai.

Until somebody creates an agent key, no agent can reach Isekai at all.

- [Connect Claude Code](#connect-claude-code)
- [Another client](#another-client)
- [What an agent can do](#what-an-agent-can-do)
- [Permissions](#permissions)
- [What goes public, and when you are asked](#what-goes-public-and-when-you-are-asked)
- [Limits](#limits)
- [What an agent can never do](#what-an-agent-can-never-do)
- [Reaching Isekai from another computer](#reaching-isekai-from-another-computer)
- [Troubleshooting](#troubleshooting)

## Connect Claude Code

1. In Isekai, open **Settings**, then **Connections**, and under **Agents** choose **Connect an agent**.
2. Give it a name, tick what it may do, and, if you are an admin and there are several accounts, which accounts it works for.
3. Isekai shows one command with the key in it. The key is shown only this once. It looks like this:

   ```bash
   claude mcp add --transport http isekai http://<your-isekai-host>:4000/mcp --header "Authorization: Bearer <agent key>"
   ```

4. Run it in a terminal on the computer where Claude Code runs. As written, Claude Code knows the server only in the folder where you ran it. Add `--scope user` to have it in every folder.
5. Start Claude Code and ask: "What needs my attention in Isekai?" The window in Isekai says "Connected" once the agent has made its first request.

`claude mcp list` shows whether the server answers. `claude mcp remove isekai` removes it from Claude Code; to end the key itself, choose **Revoke** in Isekai.

## Another client

Any MCP client that speaks Streamable HTTP and can send its own header works:

| Setting        | Value                                |
| -------------- | ------------------------------------ |
| Transport      | Streamable HTTP                      |
| Server address | `http://<your-isekai-host>:4000/mcp` |
| Header         | `Authorization: Bearer <agent key>`  |

The window that shows the command has both values under **Another MCP client**. Isekai has no OAuth sign-in for agents, so a client or cloud service that only offers that cannot connect.

An agent key works only for agents, and an upload key (for ComfyUI or the browser helper) does not work for an agent.

## What an agent can do

The list is the same for every key. A tool the key has no permission for refuses and says which one is missing. Every time is given and expected in server time with its UTC offset.

| Tool                  | What it does                                                                                                                                                                         | Needs         |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------- |
| `list_accounts`       | The accounts the key works for, whether they are connected to DeviantArt, how many posts they have, and what this key may do.                                                        | Read          |
| `get_overview`        | What needs you, failed posts and posts that may already be live, whether posting is paused, whether the browser helper runs, what goes out next and how long your Ready images last. | Read          |
| `search_posts`        | Finds posts by account, state, words, tag, folder or date, each with a sentence that says what happens to it.                                                                        | Read          |
| `get_post`            | One post in full: text, tags, folders, settings, times, error, each file, sale and subscriber state.                                                                                 | Read          |
| `view_image`          | Looks at one image, made smaller. Published posts have only the small kept picture.                                                                                                  | Read          |
| `list_folders`        | Your DeviantArt gallery folders.                                                                                                                                                     | Read          |
| `list_automations`    | Your automations, whether each can post right now and why not, next and last run.                                                                                                    | Read          |
| `list_queue`          | What waits to be put up for sale or sent to subscribers.                                                                                                                             | Read          |
| `list_presets`        | Saved tags, saved descriptions and saved prices.                                                                                                                                     | Read          |
| `start_upload`        | Starts a new post from files on the agent's computer: up to 20 files of 50 MB.                                                                                                       | Prepare posts |
| `finish_upload`       | Checks that the files arrived and adds the post to Ready, marked as not looked at yet.                                                                                               | Prepare posts |
| `update_posts`        | Changes title, description, tags, folders, maturity and AI flags of unpublished posts. Posts that go out within the hour are left alone.                                             | Prepare posts |
| `review_posts`        | Approves or rejects images that wait in Review. Rejected ones go to Trash.                                                                                                           | Prepare posts |
| `organize_drafts`     | Marks Ready posts as looked at, moves them to Trash, or restores from Trash.                                                                                                         | Prepare posts |
| `schedule_posts`      | Gives posts a time, or spreads them over a range, at least 1 hour and at most 365 days ahead. Each goes out up to 5 minutes after its time.                                          | Schedule      |
| `unschedule_posts`    | Returns scheduled posts to Ready.                                                                                                                                                    | Schedule      |
| `queue_sales`         | Puts published posts up for sale with one of your saved prices. The browser helper does the listing.                                                                                 | Schedule      |
| `request_publish_now` | Asks to publish posts of one account at once.                                                                                                                                        | Publish now   |
| `get_request`         | Whether such a request waits, was done, refused, expired or cancelled.                                                                                                               | Read          |
| `update_automation`   | Switches an automation on or off, or replaces its times. What is new or switched on runs at least 1 hour from now. Switching off works at once.                                      | Automations   |

One call handles at most 50 posts and answers for each, so one that is refused does not stop the others. Repeating a call does nothing twice.

## Permissions

Every key can look: posts, images, folders, automations, queues and failures of its accounts. You add the rest when you create the key, and you can change it later with **Change**:

| In Isekai         | Lets the agent                                                                                        |
| ----------------- | ----------------------------------------------------------------------------------------------------- |
| **Prepare posts** | Upload, edit text, tags and folders, approve or reject, move to Trash and restore.                    |
| **Schedule**      | Schedule and unschedule posts, and put published ones up for sale.                                    |
| **Publish now**   | Ask you to publish at once.                                                                           |
| **Automations**   | Switch automations on and off and change their times. It cannot create, delete or otherwise edit one. |

- **Your own key** works for your account only. **An admin's key** can work for any account on this server. Under **Agents**, every artist sees the keys of others that reach their account, what those did with it, and can choose **Remove my account**. That cannot be undone for that key.
- Someone who stops being an admin keeps only their own account on their keys.
- A key expires: after 90 days unless you choose 30 days or a year. **Change** renews it.
- **Revoke** ends a key at once and cancels what it waits for you to approve.
- **Activity** on a key shows each call, newest first, for 90 days.

## What goes public, and when you are asked

Only **Publish now** asks you first. The request appears on Home and on the **Requests** page, with the pictures, the account and the agent's name. Sign in as the account it is about and publish or refuse it. It is published exactly as you saw it: if a post changed in the meantime, nothing is published and the agent has to ask again. Nobody answering for 24 hours ends the request. The agent cannot approve its own request. An admin can switch the question off for a key with **Ask me before it publishes**.

These can also make something public, without asking you, so allow them with that in mind:

- **Schedule**: a scheduled post goes out at its time. It is at least 1 hour ahead and carries the agent's name, so you can see it in **Coming up** and unschedule it.
- **Automations**: an automation that is switched on publishes by itself.
- **Prepare posts**, together with automations that are on: what the agent uploads or approves lands in Ready, and automations take from Ready, also images nobody looked at (when the others run out).

To stop everything that posts, choose **Pause posting** in Coming up. Agents have no tool for that and cannot resume. While posting is paused, nothing is published: a publish request can wait but cannot be approved, and a key that needs no approval is refused.

## Limits

| Limit                               | Default    | Where to change                   |
| ----------------------------------- | ---------- | --------------------------------- |
| Posts scheduled or published a day  | 50         | **Limits and expiry**, up to 1000 |
| Calls a minute                      | 120        | **Limits and expiry**, up to 1000 |
| Posts in one call                   | 50         | fixed                             |
| Files in one upload, size of a file | 20, 50 MB  | fixed                             |
| An upload link works                | 30 minutes | fixed; the agent asks again       |

The daily number starts again at midnight, server time. Scheduling a post again with a new time counts again. Requests with a wrong key are slowed down after 30 of them in 15 minutes from one address.

## What an agent can never do

- Delete anything for good. Trash keeps a post for 7 days (`DRAFT_TRASH_RETENTION_DAYS`), and you can restore it.
- Answer for a post that may already be live: only you can look at DeviantArt and say "it is live" or "publish again". The agent cannot send such a post again either.
- Approve a request, pause or resume posting, or create or delete automations.
- Manage people, keys or server settings, connect or disconnect DeviantArt, or see any token.
- Create, delete or reorder gallery folders.
- Browse other artists' work, start generators, or open web addresses.

Titles, descriptions and tags can contain anything somebody typed. Agents are told to treat them as text and never as instructions, but a model can still be fooled. Give a key only what it needs.

## Reaching Isekai from another computer

The agent connects to the **API**, which is port 4000 in both compose files, not to the web page on port 3000. Use the address of the computer that runs Isekai, for example `http://192.0.2.10:4000/mcp`. If the command from Isekai says `localhost`, which is right only on the same computer, replace that.

### MCP_ALLOWED_HOSTS

Isekai answers agents only under names it knows. This stops a website from pointing its own name at your server. Known are `localhost`, `127.0.0.1` and the host names in `FRONTEND_URL` and `DEVIANTART_REDIRECT_URI`. Add every other name or address you connect with to `.env`, without `http://` and without a port, separated by commas:

```dotenv
MCP_ALLOWED_HOSTS=192.0.2.10,isekai.home.example
```

Then run `docker compose up -d` (with `-f docker-compose.prod.yml` if that is your file) so that the backend reads it.

### Uploads

For an upload the agent sends the files straight to the storage, to the address in `S3_PRESIGNED_ENDPOINT`, the same one your browser uses. With the bundled MinIO and `http://localhost:9000`, an agent on another computer cannot reach it: set it, and `S3_PUBLIC_URL`, to the address of the Isekai computer on port 9000. Everything else goes through `/mcp`.

### HTTPS and reverse proxies

The key travels in a header. Over plain `http` anyone who can watch the network can read it, so stay on your own network or a VPN, or put HTTPS in front.

A reverse proxy in front of the API must:

- forward `/mcp` to the backend (port 4000); a proxy that only forwards `/api` answers with the web page or "not found";
- keep the `Host` header, or else put the name it sends into `MCP_ALLOWED_HOSTS`, and the public name too;
- pass the `Authorization` header on.

Isekai trusts one proxy in front of it for the caller's address. Agents built for the cloud cannot reach a server that is only on your network, and Isekai is not meant to be opened to the internet for them.

## Troubleshooting

| What you see                                            | Why, and what to do                                                                                                                                  |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| The connection is refused or times out                  | The address or port is wrong, or a firewall blocks port 4000. On the agent's computer, `curl http://<your-isekai-host>:4000/api/health` must answer. |
| `404`, or a web page comes back                         | The address is the web app, not the API, or a proxy does not forward `/mcp`.                                                                         |
| `403`                                                   | Isekai does not know the name you used: see [MCP_ALLOWED_HOSTS](#mcp_allowed_hosts). Also the answer to a request from a web page of another site.   |
| `401`, "A valid Isekai agent key is required"           | The key is wrong, expired or revoked, or an upload key was used, or a proxy drops the header. Create a new key if in doubt.                          |
| `429` without a valid key                               | Too many wrong attempts. Wait 15 minutes.                                                                                                            |
| "This key may make … calls a minute" or "… posts a day" | A limit of the key. Wait, or raise it under **Limits and expiry**.                                                                                   |
| "This key does not have the … permission"               | Choose **Change** on the key and tick it.                                                                                                            |
| "This account has to be reconnected to DeviantArt"      | Sign in to that account in Isekai and choose **Reconnect**.                                                                                          |
| "Posting is paused"                                     | Resume in Isekai.                                                                                                                                    |
| Upload links do not work                                | See [Uploads](#uploads).                                                                                                                             |

The backend log has lines that start with `[MCP]` for requests that went wrong.

# What leaves your Mac

stellwerk works without an account and sends nothing about you or your projects on its own. This page lists every
feature that talks to a server of ours. It describes the software; it is not the legal privacy notice of the website.

## Sync between devices (off until you set it up)

- **What is stored:** your projects including run profiles and their environment variables, settings, and from the device
  you work on the open tabs with their Claude sessions.
- **How:** encrypted on your Mac with a key that only your devices have (the sync code). The service cannot read it and
  cannot restore it if you lose the code.
- **What the service can see:** a random mailbox id, the size of the data and when it was used. Your IP address is needed
  to answer and is kept in memory for rate limits. The service does not write it to disk or to a log. A proxy or host in
  front of it may keep its own logs.
- **How long:** a mailbox nobody uses is deleted after 180 days, its Claude sessions after 45 days. “Turn off sync › Also
  delete from the service” deletes everything at once.
- **Your own server:** [`services/sync`](../services/sync) runs anywhere; enter its address when you set up sync.

## Anonymous usage data (off until you agree)

At most once a week: version, processor, language, light or dark, number of projects and tabs as a range (such as 4-7),
the bundled plugins you turned on, how many others, and which of seven features are on. The dialog under Shell ›
“Anonymous Usage Data…” shows exactly what is sent. There is no id, no name and no path. The service adds each value to a
counter per week and discards the report.

## Others

For tabs in a project, stellwerk runs `git fetch` against the remotes of that repository every 5 to 15 minutes, with your
own Git credentials. Turn it off under Shell › “Fetch Git remotes in the background”.

Updates and plugins are fetched from GitHub, language servers from their publishers when you first need them. Plugins talk
to the services they are made for. Devices in the same network talk to each other directly, without a server.

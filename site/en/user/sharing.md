# Sharing and permissions

These are the rules for who can read and write which pages.

## Three levels

```
Server     … administrator or regular user
 └ Workspace … which workspaces you are in, and with what role
    └ Page      … who can read or write each page (if not restricted, the workspace role applies)
```

## Workspace roles (shared workspaces)

Roles fall into two groups: **people who manage** and **people who use**.

| | Role | What they can do |
|---|---|---|
| Manage | Workspace admin | Read and write pages, change settings such as the name, invite people, switch members, change page sharing |
| Use | Member (can edit) | Read, write, and create pages |
| Use | Member (read only) | Read pages (can be allowed to write a single page) |

- Page permissions do not apply to people who manage. They can open every page.
- The two member roles differ in whether they can write a page that has no page setting, and whether they can create pages or tags or move pages to trash.

- Invited people start as members (can edit). A workspace admin changes roles.
- System administrators choose the workspace admins.
- System administrators can manage every shared workspace even without an invitation.
  They **cannot open other people's private workspaces**, though.

## Inviting people

Workspace admins invite people with **Invite members** in the left sidebar.

- People who already have an account become members (can edit) right away.
- People without an account get an invitation email or link. They create an account from it and join in one step.

## Restricting a page

For each page you can decide who can read or write it. Only people who manage can change it.

1. Open the page and press **Share** → **Manage members** at the top right.
2. Under **Other workspace members**, choose the permission for every member without an individual setting.
3. In the list, choose a permission for each person. The list shows everyone with their permission on this page and the reason (individual, same as others, admin).

| Permission | Read | Write |
|---|:-:|:-:|
| Can edit | ✅ | ✅ |
| Read only | ✅ | ❌ |
| No access | ❌ | ❌ |

- ⚠️ **Pages you cannot read never appear in lists or search.** Not only the content — you cannot even tell the page exists (the title is hidden too).
- A person's own (individual) permission wins over **Other workspace members**. To remove just one person, choose **No access** on their row.
- People who manage are never locked out by page restrictions (they cannot be removed).
- If you pick a member (read only) and choose **Can edit**, they can write **inside that page only** (body, title, restoring a version). They cannot move it to trash or create pages or tags. Setting **Other workspace members** to **Can edit** does not let them write.
- Comments follow the same permission as the page (people who cannot read the page do not see its comments either).
- ⚠️ Images and attachments on a page are not covered by page restrictions. Anyone in the workspace can see them.
  Do not put anything you need to hide in that workspace.

## Creating a confidential page

For pages that only some people in the workspace should see, such as HR or management material:

1. A person who manages creates the page and, **before writing anything**, presses **Share** → **Manage members** at the top right.
2. Set **Other workspace members** to **No access**.
3. In the list, choose a permission on the row of each person who should see it (use **Add people** for anyone not shown).

People you did not pick never see the page in lists or search results, and cannot see its title. Opening the URL shows it as not found.

- People who manage (root, system admins, workspace admins) are not locked out (they can read it).
- The setting is not inherited by child pages or folders. Set it **on each page**.

::: warning Images and attachments are not hidden
Images and attachments on a page are not covered by page restrictions (comments are). Anyone in the workspace can see them.
If you keep confidential material as files, or the same small group always needs access, **ask an administrator to create a shared workspace just for those people**. That is more reliable.
:::

## Stopping sharing

Remove someone in the **Share** screen and the page disappears from their list. If they had it open, it is hidden the next time they open it.

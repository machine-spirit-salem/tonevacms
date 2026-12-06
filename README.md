# Site admin

A small admin page for adding, editing and deleting posts on the website
(`machine-spirit-salem/tonevastatic`). It runs entirely in the browser and saves
straight into the website repository through GitHub, so there is no server.

## One-time setup

1. **Publish this page.** In this repository go to Settings, then Pages. Under
   "Build and deployment" choose "Deploy from a branch", branch `main`, folder
   `/ (root)`, and save. The admin address is then
   `https://machine-spirit-salem.github.io/<this repo name>/`.
2. **Create an access token.** On GitHub open Settings, Developer settings,
   Personal access tokens, Fine-grained tokens, Generate new token.
   - Repository access: "Only select repositories", then choose `tonevastatic`.
   - Permissions: Repository permissions, Contents: **Read and write**.
   - Set an expiry you are comfortable with and copy the token (`github_pat_...`).
3. Open the admin page, paste the token and press Connect. The token is kept only
   in your browser; "Log out" removes it.

Anyone can open the admin page, but nobody can change anything without your token.

## Using it

- **Posts**: the list shows every post. Use the section tabs to filter.
  - **New post** and **Edit** work for every normal post, including the ones imported from
    the old site. Saving an imported post rebuilds its page in the standard layout (title,
    credits, videos, text and photos are kept). Posts inside a series (for example the
    exhibition "Revision of Memory") cannot be edited here.
  - **Move a post** by choosing another section in the editor and publishing.
  - **Draft posts** is a hidden section: posts saved there are not on the website. Move
    them to a real section to publish.
  - **Reorder**: open a section tab, press "Reorder this section", drag the posts (or use the
    arrows) and press Save order. New posts are added at the start.
  - **Delete** removes the post pages, its gallery card and, for posts made here, its images.
- **Sections**: add a new section. It gets its own gallery pages in both languages and a menu
  item on every page.
- **Landing page**: choose the post and the photo shown full screen on the home page. The
  title of the post is shown on it. You can upload a bigger photo for a sharper result.
- Text boxes accept `*italic*`, `**bold**` and `[link text](https://address)`. Web addresses
  on their own are turned into links.
- Images are resized in your browser before upload: 2400 px for the lightbox, 1200 px for the
  page, and a square preview for the gallery.

Note: drafts are not linked or shown on the website, but the repository is public, so their files
can be found by anyone who browses the repository on GitHub.

## How it works

Every publish is one commit in the website repository: the post pages
(`bg/<section>/<slug>/` and `en/<section>/<slug>/`), the new card in the section
page, the images in `assets/posts/` and a small data file in `cms-data/` that makes
editing possible. `templates/` holds the page layout the posts are built from, copied
from an existing post.

## Versions & reverting

- **Website (tonevastatic):** open the **Versions** tab. Type a name (e.g. `1.01.c`) and a short note, then *Save this version*. This writes `version.json` and `CHANGELOG.md` and creates a git tag `v<name>`. *Go back to this version* restores the whole site to that tag as a new commit, so nothing is lost and you can go forward again.
- **Admin (tonevacms):** versions are git tags on this repo (`v1.01.b` is the start). To go back, ask Claude, or on GitHub open Releases/Tags, pick the tag and restore its files.
- Naming: `1.01.b`, then `1.01.c`, … Current admin version is shown in the header.

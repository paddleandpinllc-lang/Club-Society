export const memberPostCollections = ["memberEvents", "quickGames", "casualMatches", "golfTeeTimes", "clubGroups", "golfGroups"];

const records = (value) => Array.isArray(value) ? value : [];
const emailFor = (record) => String(record?.ownerEmail || "").toLowerCase();
const postKey = (record) => JSON.stringify([emailFor(record), String(record.id)]);
const deletionKey = (record) => JSON.stringify([record.collection, postKey(record)]);

export function mergeMemberPostState(saved, incoming, authorizedEmail = "") {
  const deletions = new Map();
  for (const deletion of [...records(saved.memberPostDeletions), ...records(incoming.memberPostDeletions)]) {
    const ownerEmail = emailFor(deletion);
    if (!memberPostCollections.includes(deletion?.collection) || typeof deletion.id !== "string"
      || !deletion.id || deletion.id.length > 120 || !ownerEmail
      || (authorizedEmail && authorizedEmail !== ownerEmail)) continue;
    const entry = { collection: deletion.collection, id: deletion.id, ownerEmail };
    deletions.set(deletionKey(entry), entry);
  }
  const merged = { memberPostDeletions: [...deletions.values()] };
  for (const collection of memberPostCollections) {
    if (!Array.isArray(saved[collection]) && !Array.isArray(incoming[collection])) continue;
    const posts = new Map();
    for (const post of [...records(incoming[collection]), ...records(saved[collection])]) {
      if (!post || typeof post !== "object") continue;
      if (post.id && deletions.has(deletionKey({ ...post, collection }))) continue;
      const key = post.id ? postKey(post) : `legacy:${JSON.stringify(post)}`;
      const existing = posts.get(key);
      if (!existing || String(post.editedAt || "") > String(existing.editedAt || "")) posts.set(key, post);
    }
    merged[collection] = [...posts.values()];
  }
  return merged;
}

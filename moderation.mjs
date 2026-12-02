const login = document.querySelector("#moderationLogin");
const queue = document.querySelector("#moderationQueue");
const reports = document.querySelector("#reportQueue");
const images = document.querySelector("#imageQueue");
const status = document.querySelector("#moderatorStatus");
let key = "";

async function request(command, data = {}) {
  const response = await fetch("/api/member-safety", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ action: "moderation", command, ...data }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.ok) throw new Error(result.error || "Review queue unavailable.");
  return result;
}

function element(tag, text) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}

function action(label, perform) {
  const button = element("button", label);
  button.type = "button";
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      await perform();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
  return button;
}

async function renderQueue() {
  const data = await request("list");
  reports.replaceChildren();
  images.replaceChildren();
  if (!data.reports.length) reports.append(element("p", "No open reports."));
  if (!data.images.length) images.append(element("p", "No images awaiting review."));
  for (const report of data.reports) {
    const card = element("article");
    card.className = "member-safety-settings";
    const controls = element("div");
    controls.className = "member-safety-actions";
    for (const [label, command] of [["Hide reported content", "hide"], ["Limit member visibility and contact", "restrict"], ["Dismiss report", "dismiss"]]) {
      controls.append(action(label, async () => {
        if (command === "restrict" && !window.confirm("Hide this member and prevent direct contact?")) return;
        await request(command, { reportId: report.id });
        await renderQueue();
      }));
    }
    card.append(element("h3", `${report.reason} · ${report.kind}`),
      element("p", `Report ${report.id} · Member ${report.target_id} · ${report.created_at} UTC`),
      element("p", report.details || "No additional details."),
      element("blockquote", report.evidence || "No text attached."),
      controls);
    reports.append(card);
  }
  for (const image of data.images) {
    const card = element("article");
    card.className = "member-safety-settings";
    const control = element("div");
    control.className = "member-safety-actions";
    const link = { ownerId: image.owner_id, digest: image.digest };
    const preview = element("img");
    preview.alt = "Uploaded image awaiting review";
    preview.style.cssText = "display:block;max-width:min(100%,400px);max-height:320px;object-fit:contain";
    const approve = action("Approve image", async () => { await request("approve-image", link); await renderQueue(); });
    approve.disabled = true;
    control.append(action("View image", async () => {
      const result = await request("image", link);
      if (!/^data:image\/(?:jpeg|png|webp);base64,/.test(result.image)) throw new Error("Unsupported image format.");
      preview.src = result.image;
      approve.disabled = false;
    }), approve, action("Reject image", async () => { await request("reject-image", link); await renderQueue(); }));
    card.append(element("p", `Member ${image.owner_id} · ${image.created_at} UTC`), preview, control);
    images.append(card);
  }
  queue.hidden = false;
  login.hidden = true;
  status.textContent = `${data.reports.length} open reports and ${data.images.length} pending images.`;
}

login.addEventListener("submit", async (event) => {
  event.preventDefault();
  key = login.elements.key.value;
  login.reset();
  try { await renderQueue(); } catch (error) { key = ""; status.textContent = error.message; }
});
document.querySelector("#refreshQueue").addEventListener("click", () => renderQueue().catch((error) => { status.textContent = error.message; }));
document.querySelector("#closeQueue").addEventListener("click", () => {
  key = "";
  reports.replaceChildren();
  images.replaceChildren();
  status.textContent = "";
  queue.hidden = true;
  login.hidden = false;
});

(() => {
  const roots = document.querySelectorAll("[data-article-like]");

  for (const root of roots) {
    const button = root.querySelector("[data-like-button]");
    const countElement = root.querySelector("[data-like-count]");
    const statusElement = root.querySelector("[data-like-status]");
    const slug = root.dataset.slug;

    let state = null;
    let pending = false;

    function render() {
      const liked = state?.liked === true;
      const action = liked ? "取消点赞" : "点赞";
      const count = state ? state.count : null;

      button.disabled = pending || state === null;
      button.classList.toggle("is-liked", liked);
      button.classList.toggle("is-pending", pending);
      button.setAttribute("aria-pressed", String(liked));
      button.setAttribute("aria-busy", String(pending));
      button.setAttribute(
        "aria-label",
        state === null && !pending ? "点赞状态加载失败" : `${action}，当前 ${count ?? "未知"} 次`,
      );
      button.title = action;
      countElement.textContent = count === null ? "–" : count === 0 ? "赞" : String(count);
    }

    async function requestState(method) {
      const isGet = method === "GET";
      const query = isGet ? `?slug=${encodeURIComponent(slug)}` : "";
      const response = await fetch(`/api/like${query}`, {
        method,
        cache: "no-store",
        credentials: "same-origin",
        headers: {
          Accept: "application/json",
          ...(isGet ? {} : { "Content-Type": "application/json" }),
        },
        ...(isGet ? {} : { body: JSON.stringify({ slug }) }),
      });

      let data;
      try {
        data = await response.json();
      } catch {
        throw new Error("Invalid API response");
      }

      if (
        !response.ok ||
        !Number.isSafeInteger(data.count) ||
        data.count < 0 ||
        typeof data.liked !== "boolean"
      ) {
        throw new Error(data.error || "Like request failed");
      }

      return { count: data.count, liked: data.liked };
    }

    async function loadState() {
      pending = true;
      render();

      try {
        state = await requestState("GET");
        statusElement.textContent = "";
      } catch {
        state = null;
        statusElement.textContent = "点赞状态加载失败，请稍后刷新重试。";
      } finally {
        pending = false;
        render();
      }
    }

    async function toggleLike() {
      if (pending || state === null) {
        return;
      }

      const method = state.liked ? "DELETE" : "POST";
      pending = true;
      statusElement.textContent = "";
      render();

      try {
        state = await requestState(method);
      } catch {
        statusElement.textContent = "操作失败，请检查网络后重试。";
      } finally {
        pending = false;
        render();
      }
    }

    button.addEventListener("click", toggleLike);
    loadState();
  }
})();

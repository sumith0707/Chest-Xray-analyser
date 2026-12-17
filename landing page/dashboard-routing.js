const dashboards = {
  doctor: new URL("../Doctor dashboard/index.html", import.meta.url).href,
  patient: new URL("../frontend/index.html", import.meta.url).href,
};

export function redirectToDashboard(role) {
  const normalizedRole =
    typeof role === "string" ? role.trim().toLowerCase() : "";
  const destination = Object.prototype.hasOwnProperty.call(
    dashboards,
    normalizedRole,
  )
    ? dashboards[normalizedRole]
    : null;

  if (!destination) {
    throw new Error("No dashboard is configured for this account role.");
  }

  window.location.replace(destination);
}

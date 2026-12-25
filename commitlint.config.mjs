const config = {
  extends: ["@commitlint/config-conventional"],
  rules: {
    "scope-enum": [2, "always", ["api", "config", "db", "deps", "hooks", "rules", "test", "ui"]],
  },
};

export default config;

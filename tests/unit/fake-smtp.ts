import { createServer, type AddressInfo, type Socket } from "node:net";

// An SMTP server that keeps what it gets. "replies" changes its answer to a command, for example
// { RCPT: "550 no such user" }. With "hang" it accepts the connection and says nothing.
export async function fakeSmtp({ replies = {}, hang = false }: { replies?: Record<string, string>; hang?: boolean } = {}) {
  const mails: { from: string; to: string; data: string }[] = [];
  const commands: string[] = [];
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    if (hang) return;
    const say = (line: string) => socket.write(`${line}\r\n`);
    let mail = { from: "", to: "", data: "" };
    let inData = false;
    let rest = "";
    say("220 fake");
    socket.on("data", (chunk) => {
      const lines = (rest + chunk).split("\r\n");
      rest = lines.pop()!;
      for (const line of lines) {
        if (inData) {
          if (line !== ".") {
            mail.data += `${line}\n`;
            continue;
          }
          inData = false;
          mails.push(mail);
          mail = { from: "", to: "", data: "" };
          say("250 taken");
          continue;
        }
        const command = line.split(/[ :]/)[0].toUpperCase();
        commands.push(command);
        const reply = replies[command] ?? (command === "DATA" ? "354 go on" : command === "QUIT" ? "221 bye" : command === "STARTTLS" ? "502 no" : "250 ok");
        if (command === "MAIL") mail.from = /<(.*?)>/.exec(line)![1];
        if (command === "RCPT") mail.to = /<(.*?)>/.exec(line)![1];
        if (command === "DATA" && reply.startsWith("354")) inData = true;
        say(reply);
        if (command === "QUIT") socket.end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const close = () =>
    new Promise<void>((resolve) => {
      sockets.forEach((socket) => socket.destroy());
      server.close(() => resolve());
    });
  return { url: `smtp://127.0.0.1:${(server.address() as AddressInfo).port}`, mails, commands, close };
}

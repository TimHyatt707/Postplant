// Debug helper: pnpm con "<command>" ["<command>"...] — sends each to CS2's console and prints the output.
import { NetCon } from "./netcon.ts";
const con = new NetCon(Number(process.env.NETCON_PORT ?? 2121));
await con.connect(5000);
for (const c of process.argv.slice(2)) {
  console.log(`> ${c}`);
  for (const l of await con.query(c, Number(process.env.WAIT ?? 1500))) console.log(l);
}
con.close();

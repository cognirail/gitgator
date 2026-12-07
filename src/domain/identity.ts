// 提交身份「Name <email>」：网关要求 author 与 committer 都等于它。

/** 名字与邮箱都不许含 <>|\ 与控制字符；名字首尾不能是空白，邮箱恰好一个 @ */
const IDENTITY_PATTERN =
  /^(?<name>[^<>|\\\s\p{Cc}]([^<>|\\\p{Cc}]*[^<>|\\\s\p{Cc}])?) <(?<email>[^<>@|\\\s\p{Cc}]+@[^<>@|\\\s\p{Cc}]+)>$/u;

export interface Identity {
  readonly name: string;
  readonly email: string;
}

export function parseIdentity(text: string): Identity | undefined {
  const groups = IDENTITY_PATTERN.exec(text)?.groups;
  const name = groups?.name;
  const email = groups?.email;
  return name === undefined || email === undefined ? undefined : { name, email };
}

export function formatIdentity(identity: Identity): string {
  return `${identity.name} <${identity.email}>`;
}

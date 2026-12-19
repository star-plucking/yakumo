import { useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'
import brand from '../../../packages/protocol/brand.json' with { type: 'json' }

export function Brand() {
  return (
    <span className="brand">
      <img src="/yakumo-horizontal.svg" width={1040} height={242} alt={brand.name} />
      <em lang="en">{brand.slogan}</em>
    </span>
  )
}

export function BrandMeaning() {
  return (
    <table className="brand-meaning" aria-label="yakumo 名称释义">
      <tbody>
        {brand.parts.map((part) => (
          <tr key={part.syllable}>
            <th scope="row">{part.syllable}</th>
            <td lang="en">{part.meaning}</td>
            <td>{part.zh}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

export function AboutBrand() {
  const dialog = useRef<HTMLDialogElement>(null)
  return (
    <>
      <button
        className="brand-open"
        aria-label="关于 yakumo"
        title="关于 yakumo"
        onClick={() => dialog.current?.showModal()}
      >
        <Brand />
      </button>
      <dialog
        className="brand-dialog"
        aria-label="关于 yakumo"
        ref={dialog}
        onClick={(e) => {
          if (e.target === e.currentTarget) dialog.current?.close()
        }}
      >
        <div>
          <button
            className="plain brand-close"
            aria-label="关闭品牌介绍"
            onClick={() => dialog.current?.close()}
          >
            <X />
          </button>
          <img src="/yakumo-cover.svg" alt={brand.name + ' · ' + brand.slogan} />
          <BrandMeaning />
        </div>
      </dialog>
    </>
  )
}

export function LoginFrame({ children }: { children: ReactNode }) {
  return (
    <main className="login">
      <div className="login-frame">
        <div className="login-cover">
          <img src="/yakumo-cover.svg" alt={brand.name + ' · ' + brand.slogan} />
        </div>
        <BrandMeaning />
        {children}
      </div>
    </main>
  )
}

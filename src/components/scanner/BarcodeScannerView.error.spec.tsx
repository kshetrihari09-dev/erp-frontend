import { describe, test, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { createRef } from 'react'
import BarcodeScannerView from './BarcodeScannerView'

const base = () => ({
  error: 'No camera was found on this device.', videoRef: createRef<HTMLVideoElement>(), containerRef: createRef<HTMLDivElement>(),
  zoom: 1, zoomMin: 1, zoomMax: 1, zoomStep: 1, onZoomChange: vi.fn(), flashOn: false, flashSupported: false,
  onToggleFlash: vi.fn(), onSwitchCamera: vi.fn(), onClose: vi.fn(), onRetryPermission: vi.fn(),
})

describe('scanner error screen', () => {
  test('shows the message with Try Again and a Close button; Close calls onClose, Try Again does not', () => {
    const p = base()
    render(<BarcodeScannerView {...(p as any)} cameraStatus="error" />)
    expect(screen.getByText('Scanner error')).toBeTruthy()
    expect(screen.getByText(p.error)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /try again/i }))
    expect(p.onRetryPermission).toHaveBeenCalledTimes(1); expect(p.onClose).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /close scanner/i }))
    expect(p.onClose).toHaveBeenCalledTimes(1)
  })

  test('the camera-denied screen is unchanged (Try Again + Cancel)', () => {
    const p = base()
    render(<BarcodeScannerView {...(p as any)} cameraStatus="denied" />)
    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }))
    expect(p.onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: /close scanner/i })).toBeNull()
  })
})

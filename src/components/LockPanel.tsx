import { CheckCircleOutlined, EditOutlined, ReloadOutlined, UnlockOutlined } from '@ant-design/icons'
import { Alert, App, AutoComplete, Button, Checkbox, Col, Form, Input, InputNumber, Modal, Radio, Row, Select, Space, Table, Tag, Typography } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAuth } from '../lib/auth'
import { errorText } from '../lib/errors'
import { dateTime, withCurrency } from '../lib/format'
import { useT } from '../lib/i18n'
import { CURRENCIES, PAYMENT_TYPES } from '../lib/labels'
import { useRefData } from '../lib/refdata'
import { fetchAll, supabase } from '../lib/supabase'
import type { LockRow, Stock } from '../lib/supabase'
import LinkButton from './LinkButton'
import { LockStatusTag, PaymentTypeTag, StockStatusTag } from './Tags'
import { VehicleInfo } from './VehicleDrawer'
import VinSearch from './VinSearch'

type LockValues = {
  vin?: string
  customer: string
  salesperson?: string
  payment_type?: string
  paid: boolean
  amount?: number | null
  currency: string
  remark?: string
}

const optionList = (values: string[]) => values.map((v) => ({ value: v }))
const filterText = (input: string, o?: { value?: unknown }) =>
  String(o?.value ?? '')
    .toUpperCase()
    .includes(input.trim().toUpperCase())

/** 锁车表单里公用的几栏：客户、业务员、付款方式、给没给钱、金额、备注 */
function LockFields({ customers, salespeople, paid }: { customers: string[]; salespeople: string[]; paid: boolean }) {
  const t = useT()
  return (
    <>
      <Row gutter={12}>
        <Col xs={24} sm={12}>
          <Form.Item name="customer" label={t('客户')} rules={[{ required: true, whitespace: true, message: t('请填写客户') }]}>
            <AutoComplete options={optionList(customers)} showSearch={{ filterOption: filterText }} placeholder={t('客户名称')} />
          </Form.Item>
        </Col>
        <Col xs={24} sm={12}>
          <Form.Item name="salesperson" label={t('业务员')}>
            <AutoComplete options={optionList(salespeople)} showSearch={{ filterOption: filterText }} />
          </Form.Item>
        </Col>
        <Col xs={24} sm={12}>
          <Form.Item name="payment_type" label={t('付款方式')}>
            <Radio.Group optionType="button" options={PAYMENT_TYPES.map((x) => ({ value: x, label: t(x) }))} />
          </Form.Item>
        </Col>
        <Col xs={24} sm={12}>
          <Form.Item name="paid" label={t('是否给钱')}>
            <Radio.Group
              optionType="button"
              options={[
                { value: true, label: t('给了') },
                { value: false, label: t('还没给') },
              ]}
            />
          </Form.Item>
        </Col>
      </Row>
      <Form.Item label={t('金额')} extra={paid ? t('给了多少钱') : t('还没给钱的，可以填说好的金额')}>
        <Space.Compact style={{ width: '100%' }}>
          <Form.Item name="currency" noStyle>
            <Select style={{ width: 90 }} options={CURRENCIES.map((c) => ({ value: c, label: c }))} />
          </Form.Item>
          <Form.Item name="amount" noStyle>
            <InputNumber style={{ width: '100%' }} min={0} precision={2} placeholder="0.00" />
          </Form.Item>
        </Space.Compact>
      </Form.Item>
      <Form.Item name="remark" label={t('备注')}>
        <Input.TextArea rows={2} maxLength={500} />
      </Form.Item>
    </>
  )
}

const rpcArgs = (v: LockValues) => ({
  p_customer: v.customer.trim(),
  p_salesperson: v.salesperson?.trim() || undefined,
  p_payment_type: v.payment_type || undefined,
  p_paid: !!v.paid,
  p_amount: v.amount ?? undefined,
  p_currency: v.currency || 'GHS',
  p_remark: v.remark?.trim() || undefined,
})

/**
 * 锁车：客户定了车先锁住，记下锁给谁、业务员、全款 / 分期 / 挂账、给没给钱、多少钱。
 * 下面列出锁着的车（在哪、锁给谁），能改、能解锁；卖出后记录自动结束。
 */
export default function LockPanel({ done, onOpen }: { done: () => void; onOpen: (vin: string) => void }) {
  const t = useT()
  const { message } = App.useApp()
  const { canWrite } = useAuth()
  const { customers } = useRefData()
  const [form] = Form.useForm<LockValues>()
  const [editForm] = Form.useForm<LockValues>()
  const [row, setRow] = useState<Stock | null>(null)
  const [busy, setBusy] = useState(false)
  const [rows, setRows] = useState<LockRow[]>([])
  const [loading, setLoading] = useState(false)
  const [history, setHistory] = useState(false)
  const [editing, setEditing] = useState<LockRow | null>(null)
  const [releasing, setReleasing] = useState<LockRow | null>(null)
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const paid = Form.useWatch('paid', form)
  const editPaid = Form.useWatch('paid', editForm)

  const load = useCallback(async () => {
    setLoading(true)
    const { data } = await fetchAll<LockRow>(() => {
      let q = supabase.from('vehicle_lock_list').select('*').order('locked_at', { ascending: false }).order('id', { ascending: false })
      if (!history) q = q.eq('status', 'ACTIVE')
      return q
    })
    setRows(data)
    setLoading(false)
  }, [history])

  useEffect(() => {
    void load()
  }, [load])

  // 业务员下拉：以前锁车填过的名字
  const salespeople = useMemo(() => [...new Set(rows.map((r) => r.salesperson?.trim() ?? '').filter(Boolean))].sort(), [rows])
  const changed = () => {
    void load()
    done()
  }

  const locked = row?.lock_id ? row : null
  const notInStock = row && row.stock_status !== 'In Stock'

  const submit = async (v: LockValues) => {
    if (!row?.vin) return message.error(t('请先找到这台车'))
    setBusy(true)
    const { error } = await supabase.rpc('lock_vehicle', {
      p_vin: row.vin,
      ...rpcArgs(v),
    })
    setBusy(false)
    if (error) return message.error(errorText(error))
    message.success(t('锁车成功：{vin} 锁给 {who}', { vin: row.vin, who: v.customer.trim() }))
    form.resetFields()
    setRow(null)
    changed()
  }

  const openEdit = (r: LockRow) => {
    editForm.setFieldsValue({
      customer: r.customer ?? '',
      salesperson: r.salesperson ?? '',
      payment_type: r.payment_type ?? undefined,
      paid: !!r.paid,
      amount: r.amount,
      currency: r.currency ?? 'GHS',
      remark: r.remark ?? '',
    })
    setEditing(r)
  }

  const saveEdit = async (v: LockValues) => {
    if (!editing?.id) return
    setSaving(true)
    const { error } = await supabase.rpc('update_vehicle_lock', {
      p_id: editing.id,
      ...rpcArgs(v),
    })
    setSaving(false)
    if (error) return message.error(errorText(error))
    message.success(t('已保存'))
    setEditing(null)
    changed()
  }

  const release = async () => {
    if (!releasing?.id) return
    setSaving(true)
    const { error } = await supabase.rpc('release_vehicle_lock', {
      p_id: releasing.id,
      p_reason: reason.trim() || undefined,
    })
    setSaving(false)
    if (error) return message.error(errorText(error))
    message.success(t('已解锁：{vin}', { vin: releasing.vin ?? '' }))
    setReleasing(null)
    setReason('')
    changed()
  }

  const columns: ColumnsType<LockRow> = [
    {
      title: t('车架号'),
      dataIndex: 'vin',
      width: 200,
      fixed: 'left',
      render: (v: string, r) => (
        <div>
          <LinkButton onClick={() => onOpen(v)}>{v}</LinkButton>
          <div className="hint">{[r.brand, r.product_name, r.model, r.color].filter(Boolean).join(' · ')}</div>
        </div>
      ),
    },
    {
      title: t('当前位置'),
      dataIndex: 'current_location',
      width: 130,
      ellipsis: true,
      render: (v: string, r) => (
        <Space size={4} wrap>
          {v}
          {r.stock_status && r.stock_status !== 'In Stock' && <StockStatusTag value={r.stock_status} />}
        </Space>
      ),
    },
    { title: t('客户'), dataIndex: 'customer', width: 160, ellipsis: true },
    {
      title: t('业务员'),
      dataIndex: 'salesperson',
      width: 120,
      ellipsis: true,
    },
    {
      title: t('付款方式'),
      dataIndex: 'payment_type',
      width: 96,
      render: (v: string) => <PaymentTypeTag value={v} />,
    },
    {
      title: t('是否给钱'),
      key: 'paid',
      width: 170,
      render: (_, r) => (
        <Space size={4} wrap>
          <Tag color={r.paid ? 'green' : 'default'}>{r.paid ? t('给了') : t('还没给')}</Tag>
          {withCurrency(r.amount, r.currency)}
        </Space>
      ),
    },
    {
      title: t('锁车时间'),
      dataIndex: 'locked_at',
      width: 150,
      render: (v: string, r) => (
        <div>
          {dateTime(v)}
          {r.locked_by_name && <div className="hint">{r.locked_by_name}</div>}
        </div>
      ),
    },
    ...(history
      ? [
          {
            title: t('状态'),
            dataIndex: 'status',
            width: 150,
            render: (v: string, r: LockRow) => (
              <div>
                <LockStatusTag value={v} />
                {r.release_reason && <div className="hint">{r.release_reason}</div>}
              </div>
            ),
          },
        ]
      : []),
    { title: t('备注'), dataIndex: 'remark', ellipsis: true },
    ...(canWrite
      ? [
          {
            title: '',
            key: 'op',
            width: 140,
            fixed: 'right' as const,
            render: (_: unknown, r: LockRow) =>
              r.status === 'ACTIVE' ? (
                <Space size={0}>
                  <Button type="link" size="small" icon={<EditOutlined />} onClick={() => openEdit(r)}>
                    {t('修改')}
                  </Button>
                  <Button type="link" size="small" icon={<UnlockOutlined />} onClick={() => setReleasing(r)}>
                    {t('解锁')}
                  </Button>
                </Space>
              ) : null,
          },
        ]
      : []),
  ]

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      <div style={{ maxWidth: 760 }}>
        <Typography.Paragraph type="secondary">
          {t('客户定了车先锁住：记下锁给谁、业务员、全款 / 分期 / 挂账、给没给钱。锁着的车还在库存里，卖出后锁车记录自动结束。')}
        </Typography.Paragraph>
        {canWrite && (
          <Form form={form} name="lock" layout="vertical" onFinish={submit} requiredMark="optional" initialValues={{ paid: false, currency: 'GHS' }}>
            <Form.Item name="vin" label={t('车架号 VIN')} rules={[{ required: true, message: t('请输入车架号') }]}>
              <VinSearch onPick={setRow} autoFocus />
            </Form.Item>
            {row && (
              <div style={{ marginBottom: 16 }}>
                <VehicleInfo v={row} column={1} />
                {notInStock && <Alert style={{ marginTop: 8 }} type="error" showIcon title={t('这台车不在库，不能锁车')} />}
                {locked && (
                  <Alert
                    style={{ marginTop: 8 }}
                    type="warning"
                    showIcon
                    title={t('这台车已经锁给 {who}，要改就在下面的记录里修改', {
                      who: locked.lock_customer ?? '',
                    })}
                  />
                )}
              </div>
            )}
            <LockFields customers={customers} salespeople={salespeople} paid={!!paid} />
            <Button type="primary" htmlType="submit" block size="large" loading={busy} disabled={!row || !!notInStock || !!locked} icon={<CheckCircleOutlined />}>
              {t('确认锁车')}
            </Button>
          </Form>
        )}
      </div>
      <div>
        <Space
          wrap
          style={{
            marginBottom: 8,
            width: '100%',
            justifyContent: 'space-between',
          }}
        >
          <Typography.Title level={5} style={{ margin: 0 }}>
            {t('锁着的车')} {!history && rows.length ? `(${rows.length})` : ''}
          </Typography.Title>
          <Space wrap>
            <Checkbox checked={history} onChange={(e) => setHistory(e.target.checked)}>
              {t('显示已解锁、已售出的')}
            </Checkbox>
            <Button type="text" size="small" icon={<ReloadOutlined />} onClick={() => void load()} aria-label={t('刷新')} />
          </Space>
        </Space>
        <Table<LockRow>
          rowKey="id"
          size="small"
          loading={loading}
          columns={columns}
          dataSource={rows}
          scroll={{ x: 1100 }}
          pagination={{ pageSize: 20, hideOnSinglePage: true }}
          rowClassName={(r) => (r.status !== 'ACTIVE' ? 'row-void' : '')}
        />
      </div>
      <Modal open={!!editing} title={t('修改锁车')} okText={t('保存')} confirmLoading={saving} onOk={() => editForm.submit()} onCancel={() => setEditing(null)} destroyOnHidden>
        {editing && (
          <div style={{ marginBottom: 12 }}>
            <Typography.Text strong>{editing.vin}</Typography.Text>
            <span className="hint">　{[editing.brand, editing.product_name, editing.model, editing.color].filter(Boolean).join(' · ')}</span>
          </div>
        )}
        <Form form={editForm} layout="vertical" onFinish={saveEdit} preserve={false} requiredMark="optional">
          <LockFields customers={customers} salespeople={salespeople} paid={!!editPaid} />
        </Form>
      </Modal>
      <Modal
        open={!!releasing}
        title={t('解锁：{vin}', { vin: releasing?.vin ?? '' })}
        okText={t('解锁')}
        okButtonProps={{ danger: true }}
        confirmLoading={saving}
        onOk={() => void release()}
        onCancel={() => setReleasing(null)}
        destroyOnHidden
      >
        <Typography.Paragraph>
          {t('解锁后这台车不再锁给 {who}，可以锁给别人或者直接卖。', {
            who: releasing?.customer ?? '',
          })}
        </Typography.Paragraph>
        <div className="field-label">{t('解锁原因')}</div>
        <Input.TextArea rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t('比如：客户不要了')} />
      </Modal>
    </Space>
  )
}

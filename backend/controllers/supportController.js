import crypto from 'crypto';
import SupportTicket from '../models/SupportTicket.js';
import { resolveUserRoleKey } from '../services/rbacService.js';
import { escapeRegex } from '../utils/regex.js';

const SUPPORT_STAFF_ROLES = new Set(['super_admin', 'admin', 'manager', 'staff']);
const SUPPORT_WRITE_ROLES = new Set(['super_admin', 'admin']);
const ALLOWED_PRIORITIES = new Set(['low', 'medium', 'high', 'urgent']);
const ALLOWED_SORT_FIELDS = new Set(['created_at', 'updated_at', 'priority', 'status']);

const isSupportStaff = (user) => Boolean(user && SUPPORT_STAFF_ROLES.has(resolveUserRoleKey(user)));
const isSupportWriter = (user) => Boolean(user && SUPPORT_WRITE_ROLES.has(resolveUserRoleKey(user)));

const sanitizeTicketForResponse = (ticket, user) => {
  if (!ticket) return ticket;
  const obj = ticket.toObject ? ticket.toObject() : { ...ticket };
  if (!isSupportStaff(user)) {
    delete obj.internal_notes;
  }
  return obj;
};

// GET /api/support/tickets
export const list = async (req, res) => {
  try {
    const { page = 1, limit = 20, search, status, category, priority, assigned_to } = req.query;
    const filter = {};
    const staff = isSupportStaff(req.user);
    if (staff) {
      if (req.query.user_id) filter.user_id = req.query.user_id;
    } else {
      filter.user_id = req.userId;
    }

    if (status) filter.status = status;
    if (category) filter.category = category;
    if (priority) filter.priority = priority;
    if (assigned_to && staff) {
      filter.assigned_agent_id = assigned_to === 'unassigned' ? null : assigned_to;
    }

    if (search) {
      const safeSearch = escapeRegex(search);
      filter.$or = [
        { subject: { $regex: safeSearch, $options: 'i' } },
        { ticket_code: { $regex: safeSearch, $options: 'i' } },
        { user_email: { $regex: safeSearch, $options: 'i' } },
        { user_name: { $regex: safeSearch, $options: 'i' } }
      ];
    }

    const p = Math.max(1, parseInt(page));
    const l = Math.min(100, Math.max(1, parseInt(limit)));
    const sortBy = ALLOWED_SORT_FIELDS.has(String(req.query.sortBy || '')) ? String(req.query.sortBy) : 'created_at';
    const sort = { [sortBy]: req.query.sortOrder === 'asc' ? 1 : -1 };

    const total = await SupportTicket.countDocuments(filter);
    const rawData = await SupportTicket.find(filter).sort(sort).skip((p - 1) * l).limit(l);
    const data = rawData.map((t) => sanitizeTicketForResponse(t, req.user));

    return res.json({ success: true, data, meta: { total, page: p, limit: l, pages: Math.ceil(total / l) } });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// GET /api/support/tickets/stats
export const stats = async (req, res) => {
  try {
    const open = await SupportTicket.countDocuments({ status: { $in: ['open', 'pending', 'in_progress', 'waiting_customer'] } });
    const resolved = await SupportTicket.countDocuments({ status: 'resolved' });
    const closed = await SupportTicket.countDocuments({ status: 'closed' });
    const unassigned = await SupportTicket.countDocuments({ assigned_agent_id: null, status: { $in: ['open', 'pending', 'in_progress'] } });
    const high_priority = await SupportTicket.countDocuments({ priority: { $in: ['high', 'urgent'] }, status: { $ne: 'closed' } });

    return res.json({ success: true, data: { open, resolved, closed, unassigned, high_priority } });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// POST /api/support/tickets
export const create = async (req, res) => {
  try {
    const userId = (isSupportWriter(req.user) && req.body.user_id) ? req.body.user_id : req.userId;

    if (!req.body.subject || !String(req.body.subject).trim()) {
      return res.status(400).json({ success: false, message: 'Subject is required' });
    }

    const initialContent = String(req.body.message || req.body.content || 'Khởi tạo phiếu hỗ trợ').slice(0, 5000);
    const userName = req.user?.full_name || req.user?.username || 'Customer';
    const attachments = Array.isArray(req.body.attachments)
      ? req.body.attachments.filter(Boolean).map((a) => String(a)).slice(0, 5)
      : [];
    const priority = ALLOWED_PRIORITIES.has(String(req.body.priority || '')) ? String(req.body.priority) : 'medium';
    const senderRole = resolveUserRoleKey(req.user);

    const ticket = await SupportTicket.create({
      ticket_code: `SP${Date.now().toString().slice(-6)}${crypto.randomInt(10, 100)}`,
      user_id: userId,
      user_name: userName,
      user_email: req.user?.email || '',
      user_avatar: req.user?.avatar || null,
      branch_id: req.body.branch_id || null,
      branch_name: req.body.branch_name ? String(req.body.branch_name).slice(0, 200) : '',
      order_id: req.body.order_id || null,
      category: req.body.category ? String(req.body.category).slice(0, 100) : 'general',
      priority,
      status: 'open',
      subject: String(req.body.subject).trim().slice(0, 300),
      message: initialContent,
      attachments,
      thread: [{
        sender_type: 'user',
        sender_role: senderRole,
        sender_id: userId,
        sender_name: userName,
        content: initialContent,
        message: initialContent,
        attachments,
      }],
      messages: [{
        sender: 'user',
        sender_name: userName,
        content: initialContent,
        attachments,
      }],
    });
    return res.status(201).json({ success: true, data: sanitizeTicketForResponse(ticket, req.user), message: 'Đã tạo ticket hỗ trợ' });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// GET /api/support/tickets/:id
export const detail = async (req, res) => {
  try {
    const ticket = await SupportTicket.findById(req.params.id);
    if (!ticket) return res.status(404).json({ success: false, message: 'Ticket not found' });
    if (!isSupportStaff(req.user) && String(ticket.user_id) !== String(req.userId)) {
      return res.status(403).json({ success: false, message: 'Forbidden' });
    }
    return res.json({ success: true, data: sanitizeTicketForResponse(ticket, req.user) });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// GET /api/support/tickets/:id/messages
export const messages = async (req, res) => {
  try {
    const ticket = await SupportTicket.findById(req.params.id);
    if (!ticket) return res.status(404).json({ success: false, message: 'Ticket not found' });
    if (!isSupportStaff(req.user) && String(ticket.user_id) !== String(req.userId)) {
      return res.status(403).json({ success: false, message: 'Forbidden' });
    }
    return res.json({ success: true, data: ticket.thread });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// POST /api/support/tickets/:id/messages
export const sendMessage = async (req, res) => {
  try {
    const ticket = await SupportTicket.findById(req.params.id);
    if (!ticket) return res.status(404).json({ success: false, message: 'Ticket not found' });
    const staff = isSupportStaff(req.user);
    if (!staff && String(ticket.user_id) !== String(req.userId)) {
      return res.status(403).json({ success: false, message: 'Forbidden' });
    }

    const isUser = !staff;
    const content = String(req.body.content || req.body.message || '').slice(0, 5000);
    const roleKey = resolveUserRoleKey(req.user);
    const attachments = Array.isArray(req.body.attachments)
      ? req.body.attachments.filter(Boolean).map((a) => String(a)).slice(0, 5)
      : [];

    const msg = {
      sender_type: isUser ? 'user' : 'agent',
      sender_role: roleKey,
      sender_id: req.userId,
      sender_name: req.user?.full_name || req.user?.username || (isUser ? 'User' : 'Agent'),
      content,
      message: content,
      attachments,
    };

    ticket.thread.push(msg);
    ticket.messages.push({ sender: msg.sender_type, sender_name: msg.sender_name, content: msg.content, message: msg.content, attachments: msg.attachments }); // Legacy fallback

    // Auto status transition
    if (isUser && ticket.status === 'waiting_customer') ticket.status = 'open';
    else if (!isUser && ticket.status === 'open') ticket.status = 'in_progress';

    await ticket.save();

    // Socket.IO Emit
    const io = req.app.get('io');
    if (io) {
      const savedMsg = ticket.thread[ticket.thread.length - 1];
      io.to(String(ticket._id)).emit('new_message', Object.assign({}, savedMsg.toObject ? savedMsg.toObject() : savedMsg, { ticket_id: ticket._id }));
    }

    return res.json({ success: true, data: sanitizeTicketForResponse(ticket, req.user), message: 'Đã gửi tin nhắn' });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// PUT /api/support/tickets/:id/status
export const updateStatus = async (req, res) => {
  try {
    const updatePayload = { status: req.body.status };
    if (req.body.priority && ALLOWED_PRIORITIES.has(String(req.body.priority))) updatePayload.priority = req.body.priority;
    if (req.body.category) updatePayload.category = String(req.body.category).slice(0, 100);

    if (req.body.status === 'resolved' && req.body.status !== 'closed') updatePayload.resolved_at = new Date();
    if (req.body.status === 'closed') updatePayload.closed_at = new Date();

    const ticket = await SupportTicket.findByIdAndUpdate(req.params.id, { $set: updatePayload }, { new: true });
    if (!ticket) return res.status(404).json({ success: false, message: 'Ticket not found' });
    return res.json({ success: true, data: ticket, message: 'Cập nhật trạng thái thành công' });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// PUT /api/support/tickets/:id/assign
export const assignAgent = async (req, res) => {
  try {
    const ticket = await SupportTicket.findById(req.params.id);
    if (!ticket) return res.status(404).json({ success: false, message: 'Ticket not found' });
    ticket.assigned_agent_id = req.body.assigned_agent_id || req.userId;
    ticket.assigned_agent_name = req.body.assigned_agent_name || req.user?.username || 'Agent';
    ticket.assigned_to = ticket.assigned_agent_id; // backward compatible
    if (ticket.status === 'open') ticket.status = 'pending';
    await ticket.save();
    return res.json({ success: true, data: ticket, message: 'Gán xử lý thành công' });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// POST /api/support/tickets/:id/internal-note
export const internalNote = async (req, res) => {
  try {
    const ticket = await SupportTicket.findById(req.params.id);
    if (!ticket) return res.status(404).json({ success: false, message: 'Ticket not found' });
    ticket.internal_notes.push({
      author_name: req.user?.full_name || req.user?.username || 'Admin',
      content: String(req.body.content || '').slice(0, 5000),
    });
    await ticket.save();
    return res.json({ success: true, data: ticket, message: 'Đã thêm ghi chú nội bộ' });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

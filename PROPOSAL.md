# Project proposal: Role-based inventory management system for small stores

## 1. Problem statement
Many small retail shops and boutique stores still track inventory through paper logs or shared spreadsheets, making it easy to miss entries, duplicate records, or run out of stock without warning. These spreadsheets have no permission controls, so any employee can modify stock counts, delete records, or record stock-outs that exceed physical quantities without leaving a trace. When mistakes happen, correcting them means overwriting the old data, which destroys the audit trail. I are building a centralized inventory tracker with strict user roles, transaction validation, soft-delete safety, and rollback capability to solve these problems.

## 2. Target users and roles
I group user access into three distinct roles with clear boundaries:

| Role | Can | Cannot |
| :--- | :--- | :--- |
| **Store Staff** | <ul><li>Browse inventory and product details</li><li>Create and edit transaction drafts (Stock-In / Stock-Out)</li><li>Add multiple products and quantities to a single draft transaction (Many-to-Many)</li><li>Submit drafts for approval</li></ul> | <ul><li>Approve or reject transactions</li><li>Trigger rollbacks</li><li>Adjust stock levels directly</li><li>Soft-delete or restore products/suppliers</li><li>Manage user accounts and permissions</li></ul> |
| **Inventory Manager** | <ul><li>Run all Staff actions</li><li>Approve or reject pending transactions</li><li>Roll back approved transactions (restoring original stock levels)</li><li>Manage products, categories, and suppliers (CRUD)</li><li>Soft-delete and restore products and suppliers</li><li>Generate low-stock alerts and reorder recommendations</li></ul> | <ul><li>Create or delete user accounts</li><li>Edit user roles or system permissions</li><li>Access system administrative logs</li></ul> |
| **Administrator** | <ul><li>Run all Manager actions</li><li>Create, edit, and disable user accounts</li><li>Assign and modify user roles</li><li>View global system activity logs, system audits, and raw database recovery logs</li></ul> | <ul><li>None (has root access to all system functions)</li></ul> |

---

## 3. Domain model (ERD)

The database has 5 core models (USER, CATEGORY, PRODUCT, SUPPLIER, INVENTORY_TRANSACTION) and 2 junction tables (PRODUCT_SUPPLIER, TRANSACTION_ITEM) for a total of 7 entities. The junction tables resolve many-to-many relationships, and soft-delete columns on PRODUCT and SUPPLIER keep historical references valid.

```mermaid
erDiagram
    USER {
        int id PK
        string username
        string email
        string password_hash
        string role "Staff | Manager | Admin"
        datetime created_at
    }
    
    CATEGORY {
        int id PK
        string name
        string description
        datetime created_at
    }
    
    PRODUCT {
        int id PK
        string name
        string sku UK
        int category_id FK
        int current_stock
        int reorder_level
        int safety_buffer
        boolean is_deleted "Default: False"
        datetime deleted_at
    }
    
    SUPPLIER {
        int id PK
        string company_name
        string contact_name
        string email
        string phone
        boolean is_deleted "Default: False"
        datetime deleted_at
    }
    
    PRODUCT_SUPPLIER {
        int product_id PK, FK
        int supplier_id PK, FK
        int lead_time_days
        boolean is_preferred
    }
    
    INVENTORY_TRANSACTION {
        int id PK
        int created_by_id FK
        int approved_by_id FK "Null if Draft/Pending"
        string transaction_type "STOCK_IN | STOCK_OUT"
        string status "Draft | Pending | Approved | Rejected | RolledBack"
        datetime date_created
        datetime date_updated
        text notes
        string rollback_reason
    }
    
    TRANSACTION_ITEM {
        int id PK
        int transaction_id FK
        int product_id FK
        int quantity
        decimal unit_price
    }

    USER ||--o{ INVENTORY_TRANSACTION : "creates"
    USER ||--o{ INVENTORY_TRANSACTION : "resolves"
    CATEGORY ||--o{ PRODUCT : "categorizes"
    PRODUCT ||--o{ PRODUCT_SUPPLIER : "associated_with"
    SUPPLIER ||--o{ PRODUCT_SUPPLIER : "supplies"
    INVENTORY_TRANSACTION ||--|{ TRANSACTION_ITEM : "contains"
    PRODUCT ||--o{ TRANSACTION_ITEM : "included_in"
```

### Deliberate normalization and design decisions
1. **Many-to-many junction entities**:
   - `TRANSACTION_ITEM` is a many-to-many relationship betIen `INVENTORY_TRANSACTION` and `PRODUCT`. In actual store operations, a single receipt (`STOCK_IN`) or sales order (`STOCK_OUT`) contains multiple items. This model stores the specific `quantity` and `unit_price` of each product included in that transaction.
   - `PRODUCT_SUPPLIER` is a many-to-many relationship betIen `PRODUCT` and `SUPPLIER`. A product can be sourced from multiple suppliers (providing redundancy), and a supplier distributes multiple products. The junction table stores relation-specific metadata like `lead_time_days` and whether the supplier is the preferred choice.
2. **Denormalization of stock levels**:
   - I store `current_stock` directly on the `PRODUCT` model rather than calculating it on the fly by summing historical transactions. This ensures fast catalog browsing and reorder triggers, while Django updates these counts safely within database transactions controlled by the state machine.
3. **Soft delete fields**:
   - Both `PRODUCT` and `SUPPLIER` contain `is_deleted` and `deleted_at`. Hard-deleting a product or supplier would trigger a cascading delete of historical transactions referencing them, ruining audit records. Soft-deleting flags them as inactive for future transactions while preserving history.

---

## 4. Non-trivial business logic feature

The core feature is the **Inventory Validation, Transaction State Machine, and Audit Rollback Engine**. This engine handles state transitions and validates inventory levels to keep stock counts accurate.

```mermaid
stateDiagram-v2
    [*] --> Draft : Staff creates transaction
    Draft --> Draft : Staff edits items
    Draft --> Pending_Approval : Staff submits
    Pending_Approval --> Approved : Manager approves (Updates Stock)
    Pending_Approval --> Rejected : Manager rejects
    Approved --> Rolled_Back : Manager rolls back (Reverses Stock & Validates)
    Rejected --> [*]
    Rolled_Back --> [*]
```

### State machine lifecycle and transition rules
* **Draft**: The transaction is a working checklist. Staff can add, update, or remove products via `TRANSACTION_ITEM`. Stock levels remain unchanged.
* **Pending Approval**: Submitted for manager review. 
  - *Pre-submission Validation*: For a `STOCK_OUT`, Django verifies that `item.quantity <= product.current_stock` for each product. If a product does not have enough stock, the system blocks submission, notifies the user, and keeps the transaction in `Draft`.
  - The system checks that all referenced products and suppliers are active (`is_deleted = False`).
* **Approved**: The Inventory Manager approves the transaction. Django applies the stock modifications atomically in a database transaction:
  - For `STOCK_IN`: Adds the transaction item quantities to `product.current_stock`.
  - For `STOCK_OUT`: Subtracts the transaction item quantities from `product.current_stock`.
  - Stores the approver's ID and sets `date_updated`.
* **Rejected**: The Inventory Manager rejects the transaction. No inventory quantities change.
* **Rolled Back (The Rollback Operation)**: If a manager discovers that an approved transaction was recorded with incorrect quantities, or if a shipment was returned, they can execute a rollback. 
  - *Atomic Reversal*: The system reverses the inventory changes. For a rolled-back `STOCK_IN`, it subtracts the items' quantities. For a rolled-back `STOCK_OUT`, it adds them back.
  - *Negative Stock Prevention on Rollback*: If rolling back a `STOCK_IN` transaction would cause any product's stock to fall below zero (e.g., if the received items Ire already sold), the rollback fails. The entire operation aborts, the status remains `Approved`, and a validation exception is returned.
  - *Audit Log Preservation*: Instead of deleting or editing the approved transaction, Django updates the status to `Rolled Back`, recording the rollback actor, timestamp, and a mandatory text `rollback_reason`.

### Soft delete constraints and logic
* **Supplier Deletion Constraint**: A `SUPPLIER` cannot be soft-deleted if they are the *only* supplier associated with an active (non-deleted) product. The system blocks the delete operation and prompts the manager to link an alternative supplier to the product(s) first.
* **Product Deletion Constraint**: A `PRODUCT` can be soft-deleted by setting `is_deleted = True` and recording the current time in `deleted_at`. 
  - Soft-deleted products are excluded from product catalogs and cannot be added to new transaction drafts.
  - Historical `TRANSACTION_ITEM` records referencing a soft-deleted product remain fully readable.

### Reorder Recommendation Engine
* Periodically (or on dashboard load), the engine scans active products where `current_stock <= reorder_level`.
* It marks these products as "Low Stock" and recommends a replenishment quantity using the following formula:
  $$\text{Reorder Quantity} = (\text{reorder\_level} - \text{current\_stock}) + \text{safety\_buffer}$$
* The recommendation engine lists the preferred supplier from `PRODUCT_SUPPLIER`. If no preferred supplier is configured, it recommends the supplier with the shortest `lead_time_days`.

---

## 5. User stories

### Store staff
1. **Create Transaction Draft (Many-to-Many)**
   - *User Story*: As a store staff member, I want to create a draft transaction containing multiple products and quantities, so that I can document a bulk shipment or inventory release in a single document.
   - *Acceptance Criteria*:
     - The staff member can search and add multiple distinct products to a transaction.
     - Each added item must have a quantity greater than zero.
     - The transaction status is saved as `Draft` without modifying inventory levels.

2. **Submit Transaction for Approval**
   - *User Story*: As a store staff member, I want to submit a completed transaction draft for manager approval, so that the changes can be officially applied.
   - *Acceptance Criteria*:
     - Transition transaction status from `Draft` to `Pending Approval`.
     - The transaction details lock as read-only for Staff once submitted.
     - Submission fails if the transaction has no items or references soft-deleted products/suppliers.

3. **Verify Stock-Out Availability**
   - *User Story*: As a store staff member, I want the system to block submission of a stock-out transaction if I have insufficient stock, so that I don't approve physically impossible operations.
   - *Acceptance Criteria*:
     - If the quantity of any item in a `STOCK_OUT` transaction exceeds its `current_stock`, submission is blocked.
     - An error message highlights the specific products that lack sufficient stock.

4. **Browse Inventory Status**
   - *User Story*: As a store staff member, I want to view a list of all products, their category, and their current stock levels, so that I can quickly ansIr customer inquiries.
   - *Acceptance Criteria*:
     - Displays product name, SKU, category, and current stock.
     - Soft-deleted products are hidden from the standard inventory view.

### Inventory manager
5. **Approve Transaction**
   - *User Story*: As an inventory manager, I want to approve a pending transaction, so that the stock levels in the system are updated.
   - *Acceptance Criteria*:
     - Transition transaction status from `Pending Approval` to `Approved`.
     - Adjusts `current_stock` for all items in the transaction (adds for `STOCK_IN`, subtracts for `STOCK_OUT`).
     - Logs the manager's ID as `approved_by` and records the approval timestamp.

6. **Reject Transaction**
   - *User Story*: As an inventory manager, I want to reject a pending transaction, so that incorrect or unverified inventory changes are not applied.
   - *Acceptance Criteria*:
     - Transition status from `Pending Approval` to `Rejected`.
     - Stock levels remain unchanged.
     - The manager can optionally input rejection notes.

7. **Rollback Approved Transaction**
   - *User Story*: As an inventory manager, I want to roll back an approved transaction that contained errors, so that the inventory is restored to its previous state.
   - *Acceptance Criteria*:
     - The transaction must be in the `Approved` state.
     - Transition status to `Rolled Back` and request a mandatory `rollback_reason`.
     - Reverses stock changes atomically (subtracts for `STOCK_IN`, adds for `STOCK_OUT`).
     - If rolling back a `STOCK_IN` transaction would reduce any product's stock below zero, the rollback fails and displays a validation error detailing which products have insufficient stock.

8. **Soft-Delete Product**
   - *User Story*: As an inventory manager, I want to soft-delete a product I no longer stock, so that staff cannot use it for future transactions.
   - *Acceptance Criteria*:
     - Sets the product record to `is_deleted = True` and saves the deletion timestamp.
     - The product is immediately omitted from dropdown selectors and active catalog listings.
     - Historical transactions containing the product remain visible and unchanged.

9. **Soft-Delete Supplier with Dependencies**
   - *User Story*: As an inventory manager, I want the system to block soft-deleting a supplier if they are the sole source of any active product, so that I do not have unsourced products.
   - *Acceptance Criteria*:
     - The database blocks soft-deletion if the supplier is the only associated supplier for an active product.
     - Displays a listing of the dependent products that must be re-assigned first.

### System administrator
10. **Manage User Accounts & Roles**
    - *User Story*: As a system administrator, I want to create user accounts and assign roles, so that access is restricted based on job duties.
    - *Acceptance Criteria*:
      - Can create, edit, or disable user profiles.
      - Can assign roles: Staff, Inventory Manager, or Administrator.
      - User permissions update immediately.

11. **Audit Transaction Activity**
    - *User Story*: As a system administrator, I want to view a historical log of all transaction transitions and soft-deletes, so that I can audit system changes.
    - *Acceptance Criteria*:
      - View a chronological list of all transactions, their creators, approvers, current status, and any rollback reasons.
      - View a list of soft-deleted products and suppliers, including who deleted them and when.

---

## 6. Scope

### In scope
* User authentication and role-based access control (Staff, Inventory Manager, Administrator).
* Product, Category, and Supplier management (CRUD + Soft Delete operations).
* Many-to-many relationship mappings (Product <-> Supplier and Transaction <-> Product).
* Multi-item Transaction workflows (Draft, Submit, Approve, Reject, Rollback).
* State machine transition validations (preventing negative inventory on approvals and rollbacks).
* Low-stock auto-detection dashboard.

### Stretch goals (time permitting)
* Reorder recommendation reports showing suggested quantity and preferred supplier.

### Out of scope (deliberately excluded)
* **Online Purchasing Integration**: I will not interface with payment processors; staff record and mark invoices paid manually.
* **Automated Supplier Messaging**: The system will not automatically email or fax reorder sheets to suppliers.
* **Barcode or QR Scanning**: All product additions and lookups take place textually via search/SKU.
* **Multi-Warehouse Support**: I assume a single physical warehouse or store location.
* **Machine Learning / Demand Forecasting**: Reorders are based strictly on fixed thresholds rather than sales forecasting models.
* **External Accounting Sync**: No automated integrations with systems like QuickBooks or Xero.

---

## 7. Deployment target

* **Frontend Framework**: Next.js (React)
* **Backend Framework**: Django REST Framework (Python)
* **Database (Development & Production)**: PostgreSQL
* **Production Hosting Platform (PaaS)**: Railway
* **Production Database Hosting**: Railway Managed PostgreSQL

---

## Certificate of authorship

I, Andrew Villorente, certify that the work submitted in this project proposal is my own, except where otherwise acknowledged. I have not used any unauthorized materials or assistance.

**Acknowledged outside sources**:
* Python Standard Library documentation (for JSON/XML zip parsing in helper scripts)
* Mermaid.js documentation (for ERD rendering syntax and conventions)
* CSCI 205 Course Syllabus & Project guidelines (for project constraints and template structure)
